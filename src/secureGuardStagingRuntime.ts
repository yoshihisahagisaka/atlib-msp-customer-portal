import { registerSecureGuardManualPages } from './secureGuardManualPages';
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
import { createSecureGuardAuthRouter } from './routes/secureGuardAuth';
import { createSecureGuardRouter } from './routes/secureGuard';
import { requireMspAdmin, requireSecureGuardIdentity } from './middleware/secureGuardAuth';
import { safeHttpLogRedactions, safeHttpLogSerializers } from './lib/httpLog';

// Only synthetic addresses are accepted by the Staging transport. No production
// credentials, general SMTP endpoint, forwarding, or email-body logs are used.
export function createStagingMfaMailer(env: NodeJS.ProcessEnv) {
  const user = env.SECURE_GUARD_STAGING_SMTP_USER;
  const password = env.SECURE_GUARD_STAGING_SMTP_PASSWORD;
  if (!user?.trim() || !password?.trim()) throw new Error('STAGING_MFA_SANDBOX_UNAVAILABLE');
  const mailer = new Mailer({
    host: 'sandbox.smtp.mailtrap.io', port: 587, user, password,
    from: 'secure-guard@example.test',
  }, true);
  const checkRecipient = (to: string) => {
    if (!/^[a-z0-9][a-z0-9._+-]{0,63}@example\.test$/i.test(to)) {
      throw new Error('STAGING_MFA_RECIPIENT_DENIED');
    }
  };
  return {
    sendSecureGuardMfaOtpEmail: async (to: string, code: string) => {
      checkRecipient(to);
      await mailer.sendSecureGuardMfaOtpEmail(to, code);
    },
    sendSecureGuardMfaResetEmail: async (to: string) => {
      checkRecipient(to);
      await mailer.sendSecureGuardMfaResetEmail(to);
    },
  };
}

/**
 * A restricted Staging profile of the SAME Secure Guard application and router.
 * It is shared by every synthetic tenant; this is not a per-tenant app or database.
 * No legacy Portal config, database, Zabbix, OAuth or DNSFilter write client.
 * The explicitly approved MFA profile uses only a synthetic SMTP sandbox.
 */
export async function startIsolatedSecureGuardStaging(): Promise<void> {
  if (process.env.SECURE_GUARD_DB_MODE !== 'dedicated'
    || process.env.SECURE_GUARD_DB_REQUIRE_DEDICATED !== 'true') {
    throw new Error('Isolated Secure Guard Staging requires dedicated database only');
  }
  const settings = readSecureGuardDatabaseSettings(process.env, 'runtime');
  if (!settings) throw new Error('Secure Guard dedicated database unavailable');

  const jwtSecret = process.env.SECURE_GUARD_JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 32) throw new Error('Missing Secure Guard Staging JWT secret');
  const rawBaseUrl = process.env.SECURE_GUARD_BASE_URL;
  if (!rawBaseUrl) throw new Error('Missing SECURE_GUARD_BASE_URL');
  let base: URL;
  try { base = new URL(rawBaseUrl); } catch { throw new Error('Invalid SECURE_GUARD_BASE_URL'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('SECURE_GUARD_BASE_URL must be an HTTPS origin');
  }
  const port = Number(process.env.PORT ?? '8080');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT');

  const realMfa = process.env.SECURE_GUARD_STAGING_MFA_ENABLED === 'true';
  let mfaMailer: ReturnType<typeof createStagingMfaMailer> | undefined;
  if (realMfa) {
    if (process.env.NODE_ENV !== 'production' || process.env.CI === 'true'
      || process.env.SECURE_GUARD_MFA_OFFLINE_E2E === 'true'
      || process.env.K_SERVICE !== 'secure-guard-staging'
      || process.env.SECURE_GUARD_STAGING_MFA_TARGET_CONFIRMATION !==
        'msp-zabbix:asia-northeast1:secumie-sg-shared-staging-db/secure_guard_staging'
      || settings.name !== 'secure_guard_staging'
      || settings.user !== 'secure_guard_runtime_staging'
      || settings.host !== '127.0.0.1' || settings.port !== 5432 || settings.socketPath) {
      throw new Error('STAGING_MFA_TARGET_MISMATCH');
    }
    // Validate key and pepper before accepting any request.
    new SecureGuardMfaCrypto(process.env);
    mfaMailer = createStagingMfaMailer(process.env);
  }

  const pool = createSecureGuardDatabasePool(settings);
  const repo = new SecureGuardRepo(pool);
  const identity = new SecureGuardIdentityService(repo, jwtSecret, '24h',
    mfaMailer?.sendSecureGuardMfaOtpEmail);
  const logger = pino({ level: 'info' });
  const app = express();
  app.set('trust proxy', true);
  app.use(pinoHttp({ logger, serializers: safeHttpLogSerializers, redact: safeHttpLogRedactions }));
  app.use(express.json());
  app.use(cookieParser());
  app.get('/healthz', (_req, res) => res.status(200).send('ok'));
  app.get('/', (_req, res) => res.redirect('/secure-guard-login.html'));

  // Business writes are always rejected. Only the fixed authentication routes
  // may write in the isolated fixture or explicitly enabled Staging MFA profile.
  const offlineMfaFixture = process.env.SECURE_GUARD_MFA_OFFLINE_E2E === 'true'
    && process.env.CI === 'true' && process.env.NODE_ENV === 'test'
    && settings.host === '127.0.0.1' && settings.port === 55432 && !settings.socketPath;
  const mfaPaths = new Set([
    '/auth/mfa/verify', '/auth/mfa/enroll/start',
    '/auth/mfa/enroll/verify', '/auth/mfa/email/resend',
    '/auth/mfa/recovery', '/auth/mfa/reauth/start', '/auth/mfa/reauth/verify',
    '/auth/invitations/accept',
  ]);
  app.use('/api/secure-guard', (req, res, next) => {
    const authSession = req.method === 'POST' &&
      (req.path === '/auth/login' || req.path === '/auth/logout'
        || ((offlineMfaFixture || realMfa) && (
          mfaPaths.has(req.path)
          || /^\/memberships\/[0-9a-f-]{36}\/mfa\/reset$/.test(req.path)
        )));
    if (req.method !== 'GET' && !authSession) {
      res.status(503).json({ error: 'SECURE_GUARD_STAGING_WRITES_DISABLED' });
      return;
    }
    if (req.path.startsWith('/auth/')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/secure-guard/auth', createSecureGuardAuthRouter(identity, true));
  app.use('/api/secure-guard', createSecureGuardRouter({
    identityService: identity,
    repo,
    // No DNSFilter credentials in this profile. Inventory and management
    // endpoints fail closed; real integrations require a separate S4 Gate.
    inventoryClient: new DnsFilterInventoryClient(undefined),
    // Invitation creation remains blocked. Only MFA notifications may use the
    // fixed sandbox; never expose the general-purpose production Mailer.
    mailer: {
      sendSecureGuardInvitationEmail: async () => { throw new Error('STAGING_MAIL_DISABLED'); },
      ...(mfaMailer ? { sendSecureGuardMfaResetEmail: mfaMailer.sendSecureGuardMfaResetEmail } : {}),
    },
    portalBaseUrl: base.origin,
    overageStore: new SecureGuardOverageStore(pool),
    manualLicenseAlertDeliveryEnabled: false,
    agentUninstallEnabled: false,
  }));
  app.get('/secure-guard-login.html', (_req, res) =>
    res.sendFile(path.join(__dirname, '../public/secure-guard-login.html')));
  if (realMfa) app.get('/secure-guard-accept.html', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, '../public/secure-guard-accept.html'));
  });
  app.get('/secure-guard-home.html', requireSecureGuardIdentity(identity), (_req, res) =>
    res.sendFile(path.join(__dirname, '../public/secure-guard-home.html')));
  app.get('/secure-guard-admin.html', requireSecureGuardIdentity(identity), requireMspAdmin(repo), (_req, res) =>
    res.sendFile(path.join(__dirname, '../public/secure-guard-admin.html')));
  registerSecureGuardManualPages(app, identity, repo);
  // The shared Staging profile exposes only Secure Guard assets, not Portal JS.
  app.get('/css/style.css', (_req, res) =>
    res.sendFile(path.join(__dirname, '../public/css/style.css')));
  for (const filename of ['secureGuard.js', 'secureGuardHome.js', 'secureGuardAdmin.js', 'vendor/qrcode-generator-2.0.4.js']) {
    app.get(`/js/${filename}`, (_req, res) =>
      res.sendFile(path.join(__dirname, '../public/js', filename)));
  }

  const listener = app.listen(port, () => logger.info('Secure Guard shared Staging profile ready'));
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
    } finally {
      await pool.end();
    }
  };
  process.once('SIGTERM', () => { void stop().catch(() => { process.exitCode = 1; }); });
  process.once('SIGINT', () => { void stop().catch(() => { process.exitCode = 1; }); });
}
