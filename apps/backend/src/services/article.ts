import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import {
  ArticleCurationItemSchema,
  ArticleExtractionResultSchema,
  type ArticleCurationItem,
  type ArticleExtractionRequest,
  type ArticleExtractionResult,
  type ExtractedArticleChunk
} from '@commute/contracts';
import { env } from '../config/env';
import { logEvent, toPrivacySafeId } from '../observability';
import { UpstreamFetchError, fetchWithTimeoutAndRetry } from '../upstream-fetch';

const AVERAGE_READING_WORDS_PER_MINUTE = 180;

const htmlEntityMap: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  quot: '"',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”'
};

const boilerplateLinePatterns = [
  /^(share|advertisement|sponsored|follow us)$/i,
  /^(subscribe|newsletter)$/i,
  /^all rights reserved\.?$/i
];

const maxRedirectHops = 5;

export class ArticleRequestError extends Error {
  statusCode: number;
  reason: string;

  constructor(message: string, statusCode: number, reason: string) {
    super(message);
    this.name = 'ArticleRequestError';
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

const normalizeInlineWhitespace = (value: string): string => value.replace(/\s+/g, ' ').trim();

const decodeHtmlEntity = (entity: string): string => {
  const normalized = entity.trim();
  if (normalized.startsWith('#x') || normalized.startsWith('#X')) {
    const codePoint = Number.parseInt(normalized.slice(2), 16);
    return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : `&${entity};`;
  }

  if (normalized.startsWith('#')) {
    const codePoint = Number.parseInt(normalized.slice(1), 10);
    return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : `&${entity};`;
  }

  return htmlEntityMap[normalized] ?? `&${entity};`;
};

const decodeHtmlEntities = (value: string): string =>
  value.replace(/&([^;\s]+);/g, (_match, entity) => decodeHtmlEntity(entity));

const getTagAttributeValue = (tag: string, attributeName: string): string | undefined => {
  const attributePattern = new RegExp(
    `${attributeName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`,
    'i'
  );
  const match = attributePattern.exec(tag);
  const candidate = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!candidate) {
    return undefined;
  }

  const normalized = normalizeInlineWhitespace(decodeHtmlEntities(candidate));
  return normalized.length > 0 ? normalized : undefined;
};

const extractMetaContent = (html: string, key: 'name' | 'property', value: string): string | undefined => {
  const metaTagPattern = /<meta\b[^>]*>/gi;
  for (const rawTagMatch of html.matchAll(metaTagPattern)) {
    const rawTag = rawTagMatch[0];
    if (!rawTag) {
      continue;
    }

    const keyValue = getTagAttributeValue(rawTag, key);
    if (!keyValue || keyValue.toLowerCase() !== value.toLowerCase()) {
      continue;
    }

    const content = getTagAttributeValue(rawTag, 'content');
    if (content) {
      return content;
    }
  }

  return undefined;
};

const extractCanonicalUrl = (html: string, fallbackUrl: string): string => {
  const linkPattern = /<link\b[^>]*>/gi;
  for (const rawTagMatch of html.matchAll(linkPattern)) {
    const rawTag = rawTagMatch[0];
    if (!rawTag) {
      continue;
    }

    const rel = getTagAttributeValue(rawTag, 'rel');
    if (!rel || !rel.toLowerCase().split(/\s+/).includes('canonical')) {
      continue;
    }

    const href = getTagAttributeValue(rawTag, 'href');
    if (!href) {
      continue;
    }

    try {
      return new URL(href, fallbackUrl).toString();
    } catch (_error) {
      return fallbackUrl;
    }
  }

  return fallbackUrl;
};

const extractHtmlLanguage = (html: string): string | undefined => {
  const htmlTagMatch = /<html\b[^>]*>/i.exec(html);
  if (!htmlTagMatch || !htmlTagMatch[0]) {
    return undefined;
  }

  const lang = getTagAttributeValue(htmlTagMatch[0], 'lang');
  if (!lang) {
    return undefined;
  }

  const normalized = lang.trim();
  if (normalized.length < 2 || normalized.length > 16) {
    return undefined;
  }

  return normalized;
};

const extractTagInnerHtml = (html: string, tag: string): string | undefined => {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = pattern.exec(html);
  return match?.[1];
};

const removeNonContentNodes = (html: string): string => {
  let current = html.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of ['script', 'style', 'noscript', 'svg', 'iframe', 'nav', 'footer', 'aside', 'form']) {
    const pattern = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    current = current.replace(pattern, ' ');
  }

  return current;
};

const normalizeParagraph = (value: string): string => {
  const normalized = normalizeInlineWhitespace(decodeHtmlEntities(value));
  if (normalized.length === 0) {
    return '';
  }

  if (boilerplateLinePatterns.some((pattern) => pattern.test(normalized))) {
    return '';
  }

  return normalized;
};

const extractReadableText = (html: string): string => {
  const preferredRoots = [
    extractTagInnerHtml(html, 'article'),
    extractTagInnerHtml(html, 'main'),
    extractTagInnerHtml(html, 'body'),
    html
  ];
  const rootHtml = preferredRoots.find((candidate) => Boolean(candidate && candidate.trim().length > 0)) ?? html;

  const cleanedHtml = removeNonContentNodes(rootHtml)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(
      /<\/?(?:p|div|section|article|main|li|ul|ol|h1|h2|h3|h4|h5|h6|blockquote|pre|tr|td)\b[^>]*>/gi,
      '\n'
    );

  const noTags = cleanedHtml.replace(/<[^>]+>/g, ' ');
  const lines = noTags
    .split(/\n+/)
    .map((line) => normalizeParagraph(line))
    .filter((line) => line.length > 0);

  const dedupedLines: string[] = [];
  for (const line of lines) {
    const previousLine = dedupedLines[dedupedLines.length - 1];
    if (previousLine !== line) {
      dedupedLines.push(line);
    }
  }

  return dedupedLines.join('\n\n');
};

const trimToMaxChars = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) {
    return value;
  }

  const truncated = value.slice(0, maxChars);
  const safeBoundary = Math.max(
    truncated.lastIndexOf('\n\n'),
    truncated.lastIndexOf('. '),
    truncated.lastIndexOf('! '),
    truncated.lastIndexOf('? ')
  );
  if (safeBoundary > Math.floor(maxChars * 0.6)) {
    return truncated.slice(0, safeBoundary + 1).trim();
  }

  const wordBoundary = truncated.lastIndexOf(' ');
  if (wordBoundary > Math.floor(maxChars * 0.8)) {
    return truncated.slice(0, wordBoundary).trim();
  }

  return truncated.trim();
};

const toWordCount = (value: string): number => value.split(/\s+/).filter((word) => word.length > 0).length;

const toReadingMinutes = (wordCount: number): number =>
  Math.max(1, Number((wordCount / AVERAGE_READING_WORDS_PER_MINUTE).toFixed(1)));

const splitSegmentByWords = (value: string, maxChars: number): string[] => {
  const words = value.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) {
    return [];
  }

  const segments: string[] = [];
  let current = '';
  for (const word of words) {
    if (word.length > maxChars) {
      if (current) {
        segments.push(current);
        current = '';
      }

      for (let index = 0; index < word.length; index += maxChars) {
        segments.push(word.slice(index, index + maxChars));
      }
      continue;
    }

    const nextValue = current ? `${current} ${word}` : word;
    if (nextValue.length <= maxChars) {
      current = nextValue;
    } else {
      segments.push(current);
      current = word;
    }
  }

  if (current) {
    segments.push(current);
  }

  return segments;
};

const splitParagraph = (paragraph: string, maxChars: number): string[] => {
  if (paragraph.length <= maxChars) {
    return [paragraph];
  }

  const sentences = paragraph
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => normalizeInlineWhitespace(sentence))
    .filter((sentence) => sentence.length > 0);
  if (sentences.length <= 1) {
    return splitSegmentByWords(paragraph, maxChars);
  }

  const segments: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        segments.push(current);
        current = '';
      }
      segments.push(...splitSegmentByWords(sentence, maxChars));
      continue;
    }

    const nextValue = current ? `${current} ${sentence}` : sentence;
    if (nextValue.length <= maxChars) {
      current = nextValue;
    } else {
      segments.push(current);
      current = sentence;
    }
  }

  if (current) {
    segments.push(current);
  }

  return segments;
};

const createNarrationChunks = (fullText: string, chunkTargetChars: number, maxChunks: number): ExtractedArticleChunk[] => {
  const segmentCandidates = fullText
    .split(/\n{2,}/u)
    .map((paragraph) => normalizeInlineWhitespace(paragraph))
    .filter((paragraph) => paragraph.length > 0)
    .flatMap((paragraph) => splitParagraph(paragraph, chunkTargetChars));

  const chunkTexts: string[] = [];
  let currentChunk = '';

  for (const segment of segmentCandidates) {
    const nextChunk = currentChunk ? `${currentChunk}\n\n${segment}` : segment;
    if (!currentChunk || nextChunk.length <= chunkTargetChars) {
      currentChunk = nextChunk;
      continue;
    }

    chunkTexts.push(currentChunk);
    currentChunk = segment;
  }

  if (currentChunk) {
    chunkTexts.push(currentChunk);
  }

  if (chunkTexts.length === 0) {
    chunkTexts.push(fullText);
  }

  if (chunkTexts.length > maxChunks) {
    const retained = chunkTexts.slice(0, maxChunks - 1);
    const overflow = chunkTexts.slice(maxChunks - 1).join('\n\n');
    retained.push(overflow);
    chunkTexts.splice(0, chunkTexts.length, ...retained);
  }

  return chunkTexts.map((text, index) => ({
    id: `chunk-${String(index + 1).padStart(3, '0')}`,
    index,
    text,
    charCount: text.length,
    wordCount: toWordCount(text)
  }));
};

const inferTitle = (html: string, fallbackUrl: string): string => {
  const fromMeta =
    extractMetaContent(html, 'property', 'og:title') ??
    extractMetaContent(html, 'name', 'twitter:title') ??
    extractMetaContent(html, 'name', 'title');
  if (fromMeta) {
    return fromMeta;
  }

  const fromTitleTag = extractTagInnerHtml(html, 'title');
  if (fromTitleTag) {
    const normalized = normalizeParagraph(fromTitleTag);
    if (normalized) {
      return normalized;
    }
  }

  const fromHeading = extractTagInnerHtml(html, 'h1');
  if (fromHeading) {
    const normalized = normalizeParagraph(fromHeading);
    if (normalized) {
      return normalized;
    }
  }

  try {
    const parsed = new URL(fallbackUrl);
    return parsed.hostname.replace(/^www\./i, '');
  } catch (_error) {
    return 'Extracted article';
  }
};

const inferExcerpt = (html: string, readableText: string): string | undefined => {
  const metaDescription =
    extractMetaContent(html, 'name', 'description') ?? extractMetaContent(html, 'property', 'og:description');
  if (metaDescription) {
    return metaDescription;
  }

  const firstParagraph = readableText.split(/\n{2,}/u).find((paragraph) => paragraph.trim().length > 0);
  if (!firstParagraph) {
    return undefined;
  }

  return trimToMaxChars(firstParagraph, 280);
};

const inferByline = (html: string): string | undefined =>
  extractMetaContent(html, 'name', 'author') ??
  extractMetaContent(html, 'property', 'article:author') ??
  extractMetaContent(html, 'name', 'byline');

const buildArticleId = (canonicalUrl: string): string =>
  `article:${crypto.createHash('sha256').update(canonicalUrl).digest('hex').slice(0, 16)}`;

const parseHostname = (rawUrl: string): string | undefined => {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./iu, '');
  } catch (_error) {
    return undefined;
  }
};

const toIpv4Octets = (value: string): number[] | undefined => {
  const pieces = value.split('.');
  if (pieces.length !== 4) {
    return undefined;
  }

  const octets = pieces.map((segment) => Number.parseInt(segment, 10));
  if (
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255) ||
    pieces.some((segment) => segment.length === 0)
  ) {
    return undefined;
  }

  return octets;
};

const isPrivateOrReservedIpv4 = (value: string): boolean => {
  const octets = toIpv4Octets(value);
  if (!octets) {
    return false;
  }

  const [first, second] = octets;
  if (first === 10 || first === 127 || first === 0) {
    return true;
  }
  if (first === 169 && second === 254) {
    return true;
  }
  if (first === 172 && second >= 16 && second <= 31) {
    return true;
  }
  if (first === 192 && second === 168) {
    return true;
  }
  if (first === 100 && second >= 64 && second <= 127) {
    return true;
  }
  if (first === 198 && (second === 18 || second === 19)) {
    return true;
  }
  if (first === 192 && second === 0 && octets[2] === 2) {
    return true;
  }
  if (first === 198 && second === 51 && octets[2] === 100) {
    return true;
  }
  if (first === 203 && second === 0 && octets[2] === 113) {
    return true;
  }
  if (first >= 224) {
    return true;
  }

  return false;
};

const isPrivateOrReservedIpv6 = (value: string): boolean => {
  const normalized = value.toLowerCase().split('%')[0] ?? value.toLowerCase();
  if (normalized === '::1' || normalized === '::') {
    return true;
  }
  if (/^fe[89ab]/iu.test(normalized)) {
    return true;
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return true;
  }
  if (normalized.startsWith('2001:db8')) {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    const mappedIpv4 = normalized.slice('::ffff:'.length);
    return isPrivateOrReservedIpv4(mappedIpv4);
  }

  return false;
};

const isBlockedIpAddress = (address: string): boolean => {
  const addressType = net.isIP(address);
  if (addressType === 4) {
    return isPrivateOrReservedIpv4(address);
  }

  if (addressType === 6) {
    return isPrivateOrReservedIpv6(address);
  }

  return false;
};

const isBlockedHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase().replace(/\.$/u, '');
  if (normalized === 'localhost') {
    return true;
  }

  return normalized.endsWith('.localhost') || normalized.endsWith('.local');
};

const resolveHostnameAddresses = async (hostname: string): Promise<string[]> => {
  try {
    const addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    return [...new Set(addresses.map((entry) => entry.address))];
  } catch (_error) {
    throw new ArticleRequestError(
      'Article URL host could not be resolved.',
      400,
      'article-url-dns-unresolved'
    );
  }
};

const validateArticleFetchUrl = async (rawUrl: string, stage: 'source' | 'redirect' | 'resolved'): Promise<URL> => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (_error) {
    throw new ArticleRequestError('Article URL is invalid.', 400, 'article-url-invalid');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ArticleRequestError(
      'Article URL must use http or https.',
      400,
      'article-url-invalid-scheme'
    );
  }

  if (parsed.username || parsed.password) {
    throw new ArticleRequestError(
      'Article URL must not include user credentials.',
      400,
      'article-url-invalid-credentials'
    );
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/u, '');
  if (!hostname) {
    throw new ArticleRequestError('Article URL must include a hostname.', 400, 'article-url-missing-host');
  }

  if (!env.article.allowPrivateNetwork) {
    if (isBlockedHostname(hostname)) {
      throw new ArticleRequestError(
        `Article ${stage} URL targets a blocked local hostname.`,
        403,
        'article-url-blocked-host'
      );
    }

    if (isBlockedIpAddress(hostname)) {
      throw new ArticleRequestError(
        `Article ${stage} URL targets a blocked private IP address.`,
        403,
        'article-url-blocked-ip'
      );
    }

    if (net.isIP(hostname) === 0) {
      const resolvedAddresses = await resolveHostnameAddresses(hostname);
      if (resolvedAddresses.some((address) => isBlockedIpAddress(address))) {
        throw new ArticleRequestError(
          `Article ${stage} URL resolves to a blocked private network address.`,
          403,
          'article-url-blocked-dns-address'
        );
      }
    }
  }

  return parsed;
};

const fetchArticleHtml = async (
  sourceUrl: string
): Promise<{ html: string; resolvedUrl: string; fetchedAt: string }> => {
  const validatedSourceUrl = await validateArticleFetchUrl(sourceUrl, 'source');
  const sourceHost = parseHostname(validatedSourceUrl.toString());
  logEvent('provider.article.fetch.start', {
    provider: 'article-source',
    sourceHost,
    sourceRef: toPrivacySafeId(sourceUrl, 'article-url')
  });

  try {
    let currentUrl = validatedSourceUrl;
    let redirectCount = 0;
    while (true) {
      const response = await fetchWithTimeoutAndRetry(
        currentUrl.toString(),
        {
          redirect: 'manual',
          headers: {
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
            'user-agent': 'CommuteCodexBot/1.0 (+https://github.com/github)'
          }
        },
        {
          provider: 'article-source',
          operation: 'article-fetch-html',
          timeoutMs: env.article.fetchTimeoutMs,
          retries: env.upstreamFetch.retries,
          retryDelayMs: env.upstreamFetch.retryDelayMs
        }
      );

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new ArticleRequestError(
            `Article fetch redirect (${response.status}) did not include a Location header.`,
            502,
            'article-fetch-invalid-redirect'
          );
        }

        redirectCount += 1;
        if (redirectCount > maxRedirectHops) {
          throw new ArticleRequestError(
            `Article fetch exceeded redirect limit (${maxRedirectHops}).`,
            502,
            'article-fetch-too-many-redirects'
          );
        }

        const redirectedUrl = new URL(location, currentUrl).toString();
        currentUrl = await validateArticleFetchUrl(redirectedUrl, 'redirect');
        continue;
      }

      if (!response.ok) {
        throw new ArticleRequestError(
          `Article fetch failed with HTTP ${response.status}.`,
          502,
          'article-fetch-failed'
        );
      }

      const contentType = response.headers.get('content-type');
      if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
        throw new ArticleRequestError('Article fetch returned non-HTML content.', 415, 'article-fetch-non-html');
      }

      const html = await response.text();
      if (!html.trim()) {
        throw new ArticleRequestError('Article fetch returned an empty response body.', 422, 'article-empty-response');
      }

      const resolvedUrl = await validateArticleFetchUrl(response.url || currentUrl.toString(), 'resolved');

      logEvent('provider.article.fetch.finish', {
        provider: 'article-source',
        sourceHost,
        resolvedHost: parseHostname(resolvedUrl.toString()),
        statusCode: response.status
      });

      return {
        html,
        resolvedUrl: resolvedUrl.toString(),
        fetchedAt: new Date().toISOString()
      };
    }
  } catch (error) {
    if (error instanceof ArticleRequestError) {
      throw error;
    }

    if (error instanceof UpstreamFetchError && error.reason === 'timeout') {
      throw new ArticleRequestError(
        `Article fetch timed out after ${env.article.fetchTimeoutMs}ms.`,
        504,
        'article-fetch-timeout'
      );
    }

    if (error instanceof UpstreamFetchError) {
      throw new ArticleRequestError('Article fetch failed due to a network error.', 502, 'article-fetch-network-error');
    }

    throw new ArticleRequestError('Article fetch failed.', 502, 'article-fetch-failed');
  }
};

const createCurationItem = ({
  canonicalUrl,
  sourceDomain,
  title,
  excerpt,
  language,
  wordCount,
  readingMinutes
}: {
  canonicalUrl: string;
  sourceDomain: string;
  title: string;
  excerpt: string | undefined;
  language: string | undefined;
  wordCount: number;
  readingMinutes: number;
}): ArticleCurationItem =>
  ArticleCurationItemSchema.parse({
    id: buildArticleId(canonicalUrl),
    provider: sourceDomain,
    kind: 'article',
    title,
    description: excerpt,
    canonicalUrl,
    language,
    tags: [],
    wordCount,
    readingMinutes
  });

export const extractArticleContent = async (request: ArticleExtractionRequest): Promise<ArticleExtractionResult> => {
  const { html, resolvedUrl, fetchedAt } = await fetchArticleHtml(request.url);
  const canonicalUrl = extractCanonicalUrl(html, resolvedUrl);
  const readableText = trimToMaxChars(extractReadableText(html), env.article.maxChars);
  if (!readableText) {
    throw new ArticleRequestError('No readable article text could be extracted.', 422, 'article-content-empty');
  }

  const title = inferTitle(html, canonicalUrl);
  const byline = inferByline(html);
  const excerpt = inferExcerpt(html, readableText);
  const language = extractHtmlLanguage(html);
  const sourceDomain = new URL(canonicalUrl).hostname.replace(/^www\./i, '');
  const wordCount = toWordCount(readableText);
  if (wordCount <= 0) {
    throw new ArticleRequestError('No readable words were extracted from the article.', 422, 'article-content-empty');
  }

  const readingMinutes = toReadingMinutes(wordCount);
  const chunks = createNarrationChunks(readableText, env.article.chunkTargetChars, env.article.maxChunks);

  return ArticleExtractionResultSchema.parse({
    sourceUrl: request.url,
    resolvedUrl: canonicalUrl,
    sourceDomain,
    fetchedAt,
    title,
    byline,
    excerpt,
    language,
    curationItem: createCurationItem({
      canonicalUrl,
      sourceDomain,
      title,
      excerpt,
      language,
      wordCount,
      readingMinutes
    }),
    narration: {
      fullText: readableText,
      charCount: readableText.length,
      wordCount,
      chunkTargetChars: env.article.chunkTargetChars,
      chunks
    }
  });
};
