import request from 'supertest';
import { createApp } from '../src/app';

describe('Foundation Express app', () => {
  const app = createApp();

  it('GET /health returns 200 with { status: "ok" }', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('returns 404 for unknown routes', async () => {
    const response = await request(app).get('/unknown-route');

    expect(response.status).toBe(404);
  });

  it('returns 400 when request body contains malformed JSON', async () => {
    const response = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');

    expect(response.status).toBe(400);
  });
});
