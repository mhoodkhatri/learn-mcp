/** Whether a login failed because the network cut it off or was too slow. A refused password, for example, is not. */
export const wasCutOff = (error: unknown): boolean =>
  (error as { code?: string }).code === "ECONNRESET" || /timeout|terminated|socket has been closed/i.test((error as Error).message);
