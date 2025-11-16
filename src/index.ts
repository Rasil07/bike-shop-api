import { env } from 'cloudflare:workers';

import { httpServerHandler } from 'cloudflare:node';
import express from 'express';

const app = express();

// Middleware to parse JSON bodies
app.use(express.json());

// Health check endpoint
app.get('/', (req, res) => {
	res.json({ message: 'Express.js running on Cloudflare Workers!' });
});

app.get('/bikes', async (req, res) => {
	const bucket = env.BIKE_IMAGES;
	const list = await bucket.list({ prefix: 'bikes/' });

	res.json(list);
});

app.get('/file', async (req, res) => {
	try {
		const keyParam = req.query.key;
		if (!keyParam) {
			return res.status(400).json({ error: 'Missing query param "key"' });
		}

		// key is something like "bikes/<uuid>"
		const key = String(keyParam);

		const bucket = env.BIKE_IMAGES;
		const obj = await bucket.get(key);

		if (!obj) {
			return res.status(404).send('Not found');
		}

		const contentType = obj.httpMetadata?.contentType || 'application/octet-stream';

		// R2ObjectBody → ArrayBuffer → Buffer for Express
		const arrayBuffer = await obj.arrayBuffer();
		const buffer = Buffer.from(arrayBuffer);

		res.setHeader('Content-Type', contentType);
		res.setHeader('Cache-Control', 'public, max-age=31536000');

		res.send(buffer);
	} catch (err) {
		console.error('Error reading from R2', err);
		if (!res.headersSent) {
			res.status(500).send('Error fetching file');
		}
	}
});

app.delete('/file', async (req, res) => {
	try {
		const keyParam = req.query.key;
		if (!keyParam) {
			return res.status(400).json({ error: 'Missing query param "key"' });
		}

		// key is something like "bikes/<uuid>"
		const key = String(keyParam);

		const bucket = env.BIKE_IMAGES;
		await bucket.delete(key);

		res.status(204).send();
	} catch (err) {
		console.error('Error deleting from R2', err);
		if (!res.headersSent) {
			res.status(500).send('Error deleting file');
		}
	}
});
app.listen(3000);

// Wrap the server with Cloudflare’s Node handler
const expressHandler = httpServerHandler(3000);

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);

		// ---- MULTIPART UPLOAD HANDLED BY WORKER, NOT EXPRESS ----
		if (request.method === 'POST' && url.pathname === '/upload') {
			const contentType = request.headers.get('content-type') || '';
			if (!contentType.includes('multipart/form-data')) {
				return new Response(JSON.stringify({ error: 'Expected multipart/form-data with a "file" field' }), {
					status: 400,
					headers: { 'Content-Type': 'application/json' },
				});
			}

			const formData = await request.formData();
			const file = formData.get('file');

			if (!file || typeof file === 'string') {
				return new Response(JSON.stringify({ error: 'Missing file field "file"' }), {
					status: 400,
					headers: { 'Content-Type': 'application/json' },
				});
			}

			const fileObj = file as File;

			const id = crypto.randomUUID();
			const key = `bikes/${id}`;

			await env.BIKE_IMAGES.put(key, fileObj.stream(), {
				httpMetadata: {
					contentType: fileObj.type || 'application/octet-stream',
				},
			});

			return new Response(
				JSON.stringify({
					key,
				}),
				{ status: 201, headers: { 'Content-Type': 'application/json' } }
			);
		}

		// Everything else (GET /, GET /bikes, etc) → Express app
		// ---- EVERYTHING ELSE → EXPRESS ----
		// httpServerHandler(server) gives you an ExportedHandler (either function or { fetch })
		const h: any = expressHandler;

		if (typeof h === 'function') {
			// variant: handler(request, env, ctx)
			return h(request, env, ctx);
		}

		// variant: { fetch(request, env, ctx) }
		return h.fetch(request, env, ctx);
	},
};
