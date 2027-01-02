declare module 'qq-music-api' {
  export function api(path: string, query?: Record<string, unknown>): Promise<unknown>;
  export function setCookie(cookie: string): void;
}

declare module 'qq-music-api/util/sign' {
  const sign: (data: unknown) => string;
  export = sign;
}
