import { createApp } from './app';
import { env } from './config/env';
import { logEvent } from './observability';

const app = createApp();

app.listen(env.backendPort, env.backendHost, () => {
  logEvent('backend.server.started', {
    host: env.backendHost,
    port: env.backendPort,
    environment: env.appEnv
  });
});
