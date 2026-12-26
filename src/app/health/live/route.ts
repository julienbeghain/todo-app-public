// The liveness route of Fly's health check: it says only that the process serves. There is one machine, and Fly
// takes a machine that fails the check out of routing, so the route reaches neither Convex nor WorkOS.
export function GET() {
  return new Response("ok");
}
