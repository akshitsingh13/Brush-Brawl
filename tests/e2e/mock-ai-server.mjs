/* global process, console */
import http from 'node:http';

const PORT = Number(process.env.MOCK_AI_PORT ?? 4010);
let requestSeq = 0;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const high = requestSeq++ % 2 === 0;
      const recognizability = high ? 34 : 24;
      const keyVisualFeatures = high ? 25 : 19;
      const relevance = 12;
      const completeness = high ? 13 : 10;
      const totalScore =
        recognizability + keyVisualFeatures + relevance + completeness;

      const payload = {
        recognizability,
        keyVisualFeatures,
        relevance,
        completeness,
        totalScore,
        reasoning: 'Deterministic E2E evaluation.',
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `mock-${Date.now()}`,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify(payload),
              },
            },
          ],
        }),
      );
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-ai-server] listening on http://127.0.0.1:${PORT}`);
});
