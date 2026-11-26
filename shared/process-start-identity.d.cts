export type ProcessStartIdentityInspection =
  | { status: "found"; identity: string }
  | { status: "not-found" }
  | { status: "unavailable" };

export function inspectProcessStartIdentity(
  pid: number,
  platform?: NodeJS.Platform,
  spawn?: (command: string, args: string[], options: { encoding: "utf8"; timeout: number }) => {
    status?: number | null;
    stdout?: string | Buffer | null;
    signal?: string | null;
    error?: Error;
  },
): ProcessStartIdentityInspection;

export function processStartIdentity(pid: number, platform?: NodeJS.Platform): string | undefined;
