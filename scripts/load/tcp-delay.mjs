/**
 * Adds a fixed delay to a LOCAL TCP connection, to see what a slower network
 * path to the database does to reply latency (the local database answers in
 * well under a millisecond; a hosted one does not).
 *
 *   node scripts/load/tcp-delay.mjs 54399 54322 10     # 10 ms each way = 20 ms per round trip
 *
 * Then start the worker with WORKER_DATABASE_URL pointing at port 54399.
 * Local benchmarking only: it listens on and connects to 127.0.0.1 only.
 */
import net from "node:net";

const [listenPort, targetPort, delayMs] = process.argv.slice(2).map(Number);
if (!listenPort || !targetPort || !(delayMs >= 0)) {
  console.error("Usage: node scripts/load/tcp-delay.mjs <listen-port> <target-port> <delay-ms>");
  process.exit(1);
}

/** Forward chunks in order, each `delayMs` after it arrived. */
function pipeDelayed(from, to) {
  from.on("data", (chunk) => {
    setTimeout(() => {
      if (!to.destroyed) to.write(chunk);
    }, delayMs);
  });
  from.on("end", () => setTimeout(() => to.end(), delayMs));
  from.on("error", () => to.destroy());
  from.on("close", () => setTimeout(() => to.destroy(), delayMs + 50));
}

net
  .createServer((client) => {
    const upstream = net.connect(targetPort, "127.0.0.1");
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    upstream.on("error", () => client.destroy());
    pipeDelayed(client, upstream);
    pipeDelayed(upstream, client);
  })
  .listen(listenPort, "127.0.0.1", () => {
    console.log(
      `127.0.0.1:${listenPort} -> 127.0.0.1:${targetPort}, ${delayMs} ms each way (${2 * delayMs} ms per round trip)`,
    );
  });
