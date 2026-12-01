import { createHomerServer } from "./server.js";

export * from "./server.js";
export * from "./config/store.js";
export * from "./ha/client.js";
export * from "./decision/router.js";
export * from "./voice/pipeline.js";

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "0.0.0.0";
  const bundle = await createHomerServer({ logger: true });

  const shutdown = async () => {
    await bundle.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await bundle.app.listen({ port, host });
}

const isEntrypoint =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isEntrypoint) {
  void main();
}
