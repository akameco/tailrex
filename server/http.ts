export const textResponse = (status: number, message: string) => new Response(`${message}\n`, { status });

export const badRequest = (message: string) => textResponse(400, message);
export const forbidden = (why: string) => textResponse(403, `forbidden: ${why}`);
export const notFound = () => textResponse(404, "not found");

export const NO_STORE = { "cache-control": "no-store" };

export const readJson = (req: Request): Promise<unknown> => req.json().catch(() => null);
