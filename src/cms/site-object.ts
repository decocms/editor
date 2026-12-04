// The site's Durable Object (`CMS_SITE`, one per site, placed in Eastern North America next to the delivery bucket):
// it runs a save whose Studio checks already passed in the Worker (src/cms/direct.ts). Its R2 round trips take ~20 ms
// there, against ~200 ms from an edge far from the bucket. Only this Worker reaches it (no route), and it never checks
// anything itself: the Worker sends a job only after Studio allowed it on the same request.
import type { Env } from "../env";
import { runRpcJob, type RpcJob } from "./direct";
import { createR2DeliveryStore } from "./r2-store";

export class CmsSite {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (!this.env.DELIVERY) return Response.json({ error: "no CMS storage binding", code: "storage_unconfigured" }, { status: 503 });
    const job = (await request.json()) as RpcJob;
    const ops: string[] = [];
    let n = 0;
    let ms = 0;
    const store = createR2DeliveryStore(this.env.DELIVERY, {
      trace: (op, d) => {
        n++;
        ms += d;
        if (ops.length < 40) ops.push(`${op}:${Math.round(d)}`);
      },
    });
    const t = performance.now();
    const res = await runRpcJob(store, job);
    const out = new Response(res.body, res);
    out.headers.set("x-do-timing", `${n} ops ${Math.round(ms)}ms run ${Math.round(performance.now() - t)}ms`);
    return out;
  }
}
