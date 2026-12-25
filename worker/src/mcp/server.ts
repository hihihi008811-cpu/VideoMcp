// The tools Claude sees. Only what works today is listed: nothing here generates,
// analyses or renders media, and nothing can spend money or delete anything.
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { FEATURES } from '../../../shared/api';
import { ASPECT_RATIOS } from '../../../shared/validation';
import { DEMAND_MAX_MINUTES, DEMAND_RESOLUTIONS } from '../../../shared/vps';
import { estimate, getRates, getWallet, renderingEnabled } from '../lib/credits';
import { recordRenderDemand } from '../lib/demand';
import { ApiError } from '../lib/http';
import { createProject, listProjects } from '../lib/projects';
import { rateLimit } from '../lib/rateLimit';

const INSTRUCTIONS = `VideoMCP is a video studio that is still being built.
Today you can check the person's Credits, look up prices, list and create projects, and record
that they want a video rendered. It cannot yet generate voices, transcribe, analyse, edit or
render video: say so plainly instead of implying work was done. You cannot buy Credits, spend
them or delete anything.`;

export interface ToolContext {
  db: D1Database;
  userId: string;
  origin: string;
}

export function buildServer({ db, userId, origin }: ToolContext): McpServer {
  const server = new McpServer(
    { name: 'videomcp', title: 'VideoMCP', version: '0.4.0' },
    { instructions: INSTRUCTIONS },
  );

  // Results are JSON text. A refusal the person can act on is returned, not thrown.
  async function run(action: () => Promise<unknown>) {
    try {
      return { content: [{ type: 'text' as const, text: JSON.stringify(await action()) }] };
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
      const text =
        error instanceof ApiError ? error.message : 'The studio hit an error. Try again.';
      return { content: [{ type: 'text' as const, text }], isError: true };
    }
  }

  const reads = { readOnlyHint: true, openWorldHint: false };
  const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const limitWrites = () => rateLimit(db, `mcp-write:${userId}`, 20, 60);

  server.registerTool(
    'service_status',
    {
      title: 'What works today',
      description: 'Which VideoMCP features work now and which are not built yet.',
      inputSchema: z.object({}),
      annotations: reads,
    },
    () =>
      run(async () => ({
        working: FEATURES.filter((feature) => feature.available).map((feature) => feature.label),
        notBuiltYet: FEATURES.filter((feature) => !feature.available).map(
          (feature) => feature.label,
        ),
        renderingEnabled: await renderingEnabled(db),
        website: origin,
      })),
  );

  server.registerTool(
    'get_credit_balance',
    {
      title: 'Credit balance',
      description: "The person's Daily and Purchased Credits and when Daily Credits reset.",
      inputSchema: z.object({}),
      annotations: reads,
    },
    () =>
      run(async () => {
        const wallet = await getWallet(db, userId);
        return {
          dailyCredits: wallet.daily,
          purchasedCredits: wallet.purchased,
          dailyAllowance: wallet.dailyAllowance,
          dailyResetsInMinutes: Math.ceil(wallet.resetsInSeconds / 60),
          dailyCreditsEligible: Boolean(wallet.eligible),
          sharedFreeCreditsLeftToday: wallet.freeLeft,
          spentToday: wallet.spentToday,
          dailySpendingLimit: wallet.spendingLimit,
          topUpPage: `${origin}/topup`,
        };
      }),
  );

  server.registerTool(
    'estimate_cost',
    {
      title: 'Estimate cost',
      description:
        'Price one or more operations without spending anything. Operations: metadata, ' +
        'existing_transcript, keyframes, transcription, tts, tts_premium, tts_hd, subtitles, ' +
        'cut, merge, render_720p, render_1080p. A price does not mean the feature exists yet.',
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              operation: z.string().max(40),
              quantity: z
                .number()
                .int()
                .positive()
                .optional()
                .describe('Seconds for per-minute prices, characters for per-1,000 prices.'),
            }),
          )
          .min(1)
          .max(10),
      }),
      annotations: reads,
    },
    ({ items }) =>
      run(async () => {
        const result = await estimate(db, userId, items);
        const units = new Map((await getRates(db)).map((rate) => [rate.operation, rate.unit]));
        return {
          ...result,
          lines: result.lines.map((line) => ({ ...line, pricedPer: units.get(line.operation) })),
          charged: 0,
        };
      }),
  );

  server.registerTool(
    'project_list',
    {
      title: 'List projects',
      description: "The person's VideoMCP projects, most recently changed first.",
      inputSchema: z.object({}),
      annotations: reads,
    },
    () => run(async () => ({ projects: await listProjects(db, userId) })),
  );

  server.registerTool(
    'project_create',
    {
      title: 'Create project',
      description: 'Create an empty project with a name and a frame shape. Free.',
      inputSchema: z.object({
        name: z.string().min(1).max(80),
        aspect_ratio: z.enum(ASPECT_RATIOS),
      }),
      annotations: writes,
    },
    ({ name, aspect_ratio }) =>
      run(async () => {
        await limitWrites();
        return { project: await createProject(db, userId, { name, aspectRatio: aspect_ratio }) };
      }),
  );

  server.registerTool(
    'render_request',
    {
      title: 'Ask for rendering',
      description:
        'Record that the person wants video rendering, which is not available yet. Nothing is ' +
        'rendered and nothing is charged. Use only when the person asks to render.',
      inputSchema: z.object({
        resolution: z.enum(DEMAND_RESOLUTIONS),
        minutes: z.number().int().min(1).max(DEMAND_MAX_MINUTES),
      }),
      annotations: writes,
    },
    ({ resolution, minutes }) =>
      run(async () => {
        await limitWrites();
        await recordRenderDemand(db, userId, { resolution, minutes }, 'mcp');
        return {
          recorded: true,
          rendered: false,
          charged: 0,
          note: 'Rendering is not available yet. The request helps decide when to add a server.',
        };
      }),
  );

  return server;
}
