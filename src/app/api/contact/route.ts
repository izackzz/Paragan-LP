import { z } from 'zod';
import { content } from '@/i18n';

const copy = content('inquiry');
const maxBodyBytes = 24 * 1024;
const text = (max: number) => z.string().trim().min(1).max(max);
const contactSchema = z.object({
  submissionId: z.uuidv4(),
  name: text(120),
  company: text(160),
  email: z.string().trim().max(254).pipe(z.email()),
  phone: text(30),
  role: z.enum(Object.keys(copy.roles) as (keyof typeof copy.roles)[]),
  website: z
    .string()
    .trim()
    .max(500)
    .pipe(z.union([z.literal(''), z.httpUrl()])),
  interests: z
    .array(z.enum(Object.keys(copy.interests) as (keyof typeof copy.interests)[]))
    .max(Object.keys(copy.interests).length),
  source: z.enum(Object.keys(copy.sources) as (keyof typeof copy.sources)[]),
  message: text(2000),
});

async function readContact(request: Request) {
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }

    const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const parsed = contactSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return new Response(null, { status: 403 });
  }
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return new Response(null, { status: 415 });
  }

  const contact = await readContact(request);
  if (!contact) return new Response(null, { status: 400 });

  const webhook = process.env.CONTACT_N8N_WEBHOOK_URL;
  const token = process.env.CONTACT_N8N_WEBHOOK_TOKEN;
  if (!webhook || !token) return new Response(null, { status: 503 });

  try {
    const response = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Paragan-Contact-Token': token },
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        ...contact,
        role: copy.roles[contact.role],
        interests: [...new Set(contact.interests)].map((interest) => copy.interests[interest]),
        source: copy.sources[contact.source],
      }),
    });
    if (response.status === 204) return new Response(null, { status: 204 });

    console.error('Contact delivery failed: unexpected webhook status', response.status);
  } catch {
    console.error('Contact delivery failed: webhook unavailable');
  }

  return new Response(null, { status: 502 });
}
