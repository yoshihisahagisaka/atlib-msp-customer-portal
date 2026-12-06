import path from 'path';
import express from 'express';
import cookieParser from 'cookie-parser';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { readSecureGuardDatabaseSettings, createSecureGuardDatabasePool } from './db/secureGuardDatabase';
import { SecureGuardRepo } from './services/secureGuardRepo';
import { SecureGuardIdentityService } from './services/secureGuardIdentityService';
import { SecureGuardMfaCrypto } from './services/secureGuardMfa';
import { Mailer } from './services/mailer';
import { SecureGuardOverageStore } from './services/secureGuardOverageStore';
import { DnsFilterInventoryClient } from './services/dnsFilterInventoryClient';
import { DnsFilterManagementClient } from './services/dnsFilterManagementClient';
import { DnsFilterRoamingUsageClient } from './services/dnsFilterRoamingUsageClient';
import { DnsFilterAgentUninstallClient } from './services/dnsFilterAgentUninstallClient';
import { createSecureGuardAuthRouter } from './routes/secureGuardAuth';
import { createSecureGuardRouter } from './routes/secureGuard';
import { requireMspAdmin, requireSecureGuardIdentity } from './middleware/secureGuardAuth';
import { safeHttpLogRedactions, safeHttpLogSerializers } from './lib/httpLog';

const PRODUCTION_TARGET = 'msp-zabbix:asia-northeast1:secumie-sg-shared-prod-db/secure_guard';

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function boolean(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error(`Invalid ${name}`);
}

function httpsOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid SECURE_GUARD_BASE_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('SECURE_GUARD_BASE_URL must be an HTTPS origin');
  }
  return url.origin;
}

/** Dedicated production profile. It deliberately has no legacy Portal startup path. */
export async function startIsolatedSecureGuardProduction(): Promise<void> {
  const env = process.env;
  if (env.NODE_ENV !== 'production' || env.CI === 'true'
    || env.SECURE_GUARD_PRODUCTION_TARGET_CONFIRMATION !== PRODUCTION_TARGET
    || env.SECURE_GUARD_DB_MODE !== 'dedicated' || env.SECURE_GUARD_DB_REQUIRE_DEDICATED !== 'true') {
    throw new Error('SECURE_GUARD_PRODUCTION_TARGET_MISMATCH');
  }
  const settings = readSecureGuardDatabaseSettings(env, 'runtime');
  if (!settings || settings.name !== 'secure_guard' || settings.user !== 'secure_guard_runtime_prod'
    || settings.host !== '127.0.0.1' || settings.port !== 5432 || settings.socketPath
    || settings.maxConnections !== 2) {
    throw new Error('SECURE_GUARD_PRODUCTION_DATABASE_MISMATCH');
  }
  const jwtSecret = required(env, 'SECURE_GUARD_JWT_SECRET');
  if (jwtSecret.length < 32) throw new Error('Invalid SECURE_GUARD_JWT_SECRET');
  const baseUrl = httpsOrigin(required(env, 'SECURE_GUARD_BASE_URL'));
  if (env.DNSFILTER_MSP_ID !== '11473') throw new Error('DNSFILTER_MSP_ID_MISMATCH');
  const apiKey = required(env, 'DNSFILTER_API_KEY');
  const projectId = required(env, 'GCP_PROJECT_ID');
  if (projectId !== 'msp-zabbix') throw new Error('GCP_PROJECT_ID_MISMATCH');
  new SecureGuardMfaCrypto(env); // Fail before listening when key/pepper are absent or malformed.
  const mailer = new Mailer({
    host: required(env, 'SECURE_GUARD_SMTP_HOST'),
    port: Number(required(env, 'SECURE_GUARD_SMTP_PORT')),
    user: required(env, 'SECURE_GUARD_SMTP_USER'),
    password: required(env, 'SECURE_GUARD_SMTP_PASSWORD'),
    from: required(env, 'SECURE_GUARD_SMTP_FROM'),
  }, true);
  if (!Number.isInteger(Number(env.SECURE_GUARD_SMTP_PORT)) || Number(env.SECURE_GUARD_SMTP_PORT) < 1
    || Number(env.SECURE_GUARD_SMTP_PORT) > 65535) throw new Error('Invalid SECURE_GUARD_SMTP_PORT');
  const port = Number(env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT');
  const dnsFilterWrites = boolean(env, 'SECURE_GUARD_DNSFILTER_WRITES_ENABLED');
  const agentUninstall = boolean(env, 'SECURE_GUARD_AGENT_UNINSTALL_ENABLED');
  if (agentUninstall && !dnsFilterWrites) throw new Error('AGENT_UNINSTALL_REQUIRES_DNSFILTER_WRITES');

  const pool = createSecureGuardDatabasePool(settings);
  const repo = new SecureGuardRepo(pool);
  const identity = new SecureGuardIdentityService(repo, jwtSecret, '24h',
    (to, code) => mailer.sendSecureGuardMfaOtpEmail(to, code));
  const logger = pino({ level: 'info' });
  const app = express();
  app.set('trust proxy', true);
  app.use(pinoHttp({ logger, serializers: safeHttpLogSerializers, redact: safeHttpLogRedactions }));
  app.use(express.json());
  app.use(cookieParser());
  app.get('/healthz', (_req, res) => res.status(200).send('ok'));
  app.get('/', (_req, res) => res.redirect('/secure-guard-login.html'));
  app.use('/api/secure-guard', (req, res, next) => {
    if (req.path.startsWith('/auth/')) res.set('Cache-Control', 'no-store');
    // Paid Organization provisioning is not part of V1. Site/agent writes are
    // separately opt-in and remain off by default even with valid credentials.
    const organizationCreate = req.method === 'POST' && req.path === '/admin/dnsfilter/organizations';
    const siteCreate = req.method === 'POST' && /^\/admin\/organizations\/[^/]+\/sites$/.test(req.path);
    if (organizationCreate || (siteCreate && !dnsFilterWrites)) {
      res.status(503).json({ error: 'DNSFILTER_WRITE_NOT_ENABLED' }); return;
    }
    next();
  });
  app.use('/api/secure-guard/auth', createSecureGuardAuthRouter(identity, true));
  app.use('/api/secure-guard', createSecureGuardRouter({
    identityService: identity,
    repo,
    inventoryClient: new DnsFilterInventoryClient(apiKey),
    managementClient: new DnsFilterManagementClient(projectId, env.DNSFILTER_MSP_ID, () => apiKey),
    roamingUsageClient: new DnsFilterRoamingUsageClient(projectId, () => apiKey),
    agentUninstallClient: new DnsFilterAgentUninstallClient(apiKey),
    agentUninstallEnabled: agentUninstall,
    mailer,
    portalBaseUrl: baseUrl,
    overageStore: new SecureGuardOverageStore(pool),
    manualLicenseAlertDeliveryEnabled: false,
  }));
  app.get('/secure-guard-login.html', (_req, res) => res.sendFile(path.join(__dirname, '../public/secure-guard-login.html')));
  app.get('/secure-guard-accept.html', (_req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(path.join(__dirname, '../public/secure-guard-accept.html')); });
  app.get('/secure-guard-home.html', requireSecureGuardIdentity(identity), (_req, res) => res.sendFile(path.join(__dirname, '../public/secure-guard-home.html')));
  app.get('/secure-guard-admin.html', requireSecureGuardIdentity(identity), requireMspAdmin(repo), (_req, res) => res.sendFile(path.join(__dirname, '../public/secure-guard-admin.html')));
  app.get('/css/style.css', (_req, res) => res.sendFile(path.join(__dirname, '../public/css/style.css')));
  for (const filename of ['secureGuard.js', 'secureGuardHome.js', 'secureGuardAdmin.js', 'vendor/qrcode-generator-2.0.4.js']) {
    app.get(`/js/${filename}`, (_req, res) => res.sendFile(path.join(__dirname, '../public/js', filename)));
  }
  const listener = app.listen(port, () => logger.info('Secure Guard production profile ready'));
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    try { await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve())); }
    finally { await pool.end(); }
  };
  process.once('SIGTERM', () => { void stop().catch(() => { process.exitCode = 1; }); });
  process.once('SIGINT', () => { void stop().catch(() => { process.exitCode = 1; }); });
}
