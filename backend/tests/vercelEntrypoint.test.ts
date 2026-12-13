import fs from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { JwtTokenService } from '../src/auth/jwtTokenService';
import type { DatabaseClient } from '../src/db/prisma';
import type { Clock } from '../src/utils/clock';
import indexVercelApp from '../src/index';
import defaultVercelApp, {
  createLazyVercelApp,
  createVercelApp,
  getOrCreatePrismaClient,
} from '../src';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

describe('Vercel Express entrypoint and multi-service config', () => {
  const validRawEnv: Record<string, string | undefined> = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/ticket_booking?schema=public',
    JWT_SECRET: 'vercel-test-secret-do-not-leak',
    JWT_EXPIRES_IN: '1h',
    ADMIN_EMAIL: 'admin@example.com',
  };

  const fixedDate = new Date('2026-12-13T12:00:00.000Z');
  const fixedClock: Clock = {
    now: () => fixedDate,
  };

  const createStubDb = (): DatabaseClient => ({
    ping: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  });

  it('exports a default Express app from both src/index.ts and src/index.ts without eagerly requiring DATABASE_URL', () => {
    expect(typeof defaultVercelApp).toBe('function');
    expect(typeof indexVercelApp).toBe('function');
  });

  it('initializes lazily once across warm requests and routes /api/health and 404 responses', async () => {
    const db = createStubDb();
    const findUniqueMock = jest.fn<Promise<null>, [unknown]>().mockResolvedValue(null);
    const stubPrisma = {
      revokedToken: {
        findUnique: findUniqueMock,
      },
    } as unknown as PrismaClient;
    let initCount = 0;

    const app = createLazyVercelApp(() => {
      initCount += 1;
      return {
        rawEnv: validRawEnv,
        db,
        prisma: stubPrisma,
        clock: fixedClock,
      };
    });

    const tokenService = new JwtTokenService({
      secret: validRawEnv['JWT_SECRET'] ?? '',
      expiresIn: validRawEnv['JWT_EXPIRES_IN'] ?? '1h',
      clock: fixedClock,
    });
    const adminToken = tokenService.sign({
      sub: '550e8400-e29b-41d4-a716-446655440000',
      role: 'ADMIN',
    });

    const unauthRes = await request(app).get('/api/health');
    expect(unauthRes.status).toBe(401);

    const healthRes = await request(app)
      .get('/api/health')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.body).toEqual({
      status: 'ok',
      database: 'up',
      timestamp: '2026-12-13T12:00:00.000Z',
    });

    const notFoundRes = await request(app).get('/api/does-not-exist');
    const notFoundBody = notFoundRes.body as ErrorBody;
    expect(notFoundRes.status).toBe(404);
    expect(notFoundBody.code).toBe('NOT_FOUND');

    expect(initCount).toBe(1);
    expect(findUniqueMock).toHaveBeenCalledTimes(1);
    expect(db.ping).toHaveBeenCalledTimes(1);
  });

  it('createVercelApp fails fast when required runtime configuration is missing', () => {
    expect(() =>
      createVercelApp({
        rawEnv: {
          NODE_ENV: 'production',
          JWT_SECRET: 'only-secret',
          JWT_EXPIRES_IN: '1h',
        },
        db: createStubDb(),
        clock: fixedClock,
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('createLazyVercelApp returns sanitized 500 JSON if runtime configuration is invalid', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createLazyVercelApp(() => ({
      rawEnv: {
        NODE_ENV: 'production',
        JWT_SECRET: 'super-secret-value-12345',
        JWT_EXPIRES_IN: '1h',
      },
      db: createStubDb(),
      clock: fixedClock,
    }));

    const res = await request(app).get('/api/health');
    const body = res.body as ErrorBody;

    expect(res.status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred',
    });
    expect(res.text).not.toContain('super-secret-value-12345');
    expect(res.text).not.toContain('DATABASE_URL');

    errorSpy.mockRestore();
  });

  it('reuses a cached PrismaClient singleton for the same DATABASE_URL across warm invocations', () => {
    const first = getOrCreatePrismaClient(
      'postgresql://user:pass@db.example.com:5432/ticket_booking?schema=public',
    );
    const second = getOrCreatePrismaClient(
      'postgresql://user:pass@db.example.com:5432/ticket_booking?schema=public',
    );
    expect(second).toBe(first);
  });

  it('defines a valid root vercel.json for multi-service Express and Vite deployment', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const vercelJsonPath = path.join(repoRoot, 'vercel.json');
    expect(fs.existsSync(vercelJsonPath)).toBe(true);

    const parsed = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8')) as {
      services?: Record<
        string,
        {
          root?: string;
          framework?: string;
          entrypoint?: string;
          buildCommand?: string;
          outputDirectory?: string;
          rewrites?: Array<{ source: string; destination: string }>;
        }
      >;
      rewrites?: Array<{
        source: string;
        destination: string | { service: string; path?: string };
      }>;
      functions?: unknown;
      buildCommand?: unknown;
      installCommand?: unknown;
      outputDirectory?: unknown;
      framework?: unknown;
    };

    expect(parsed.functions).toBeUndefined();
    expect(parsed.buildCommand).toBeUndefined();
    expect(parsed.installCommand).toBeUndefined();
    expect(parsed.outputDirectory).toBeUndefined();
    expect(parsed.framework).toBeUndefined();

    expect(parsed.services?.['backend']).toMatchObject({
      root: 'backend',
      framework: 'express',
      entrypoint: 'src/index.ts',
      installCommand: 'npm install',
    });
    expect(parsed.services?.['backend']?.buildCommand).toBeUndefined();
    expect(parsed.services?.['frontend']).toMatchObject({
      root: 'frontend',
      framework: 'vite',
    });
    expect(parsed.services?.['frontend']?.rewrites).toBeUndefined();

    const entrypointPath = path.join(
      repoRoot,
      parsed.services?.['backend']?.root ?? '',
      parsed.services?.['backend']?.entrypoint ?? '',
    );
    expect(fs.existsSync(entrypointPath)).toBe(true);

    const schemaPath = path.join(repoRoot, 'backend', 'prisma', 'schema.prisma');
    const schemaContent = fs.readFileSync(schemaPath, 'utf8');
    expect(schemaContent).toMatch(/binaryTargets\s*=\s*\[[^\]]*"rhel-openssl-3\.0\.x"[^\]]*\]/);

    expect(parsed.rewrites).toEqual([
      { source: '/api/(.*)', destination: { service: 'backend' } },
      { source: '/(.*)', destination: { service: 'frontend' } },
    ]);

    const rootPkgPath = path.join(repoRoot, 'package.json');
    const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as {
      workspaces?: string[];
    };
    expect(rootPkg.workspaces).toEqual(expect.arrayContaining(['backend', 'frontend']));
  });
});
