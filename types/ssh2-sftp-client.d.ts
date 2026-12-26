/** Only what lib/listings/fetch.ts uses. The package has no types of its own. */
declare module "ssh2-sftp-client" {
  type Entry = { type: "-" | "d" | "l"; name: string; size: number; modifyTime: number };
  export default class SftpClient {
    constructor(name?: string);
    connect(options: {
      host: string;
      port?: number;
      username?: string;
      password?: string;
      privateKey?: string;
      readyTimeout?: number;
      hostVerifier?: (key: Buffer) => boolean;
    }): Promise<unknown>;
    exists(path: string): Promise<false | "d" | "-" | "l">;
    list(path: string): Promise<Entry[]>;
    stat(path: string): Promise<{ size: number; modifyTime: number }>;
    get(path: string): Promise<string | Buffer>;
    end(): Promise<boolean>;
    on(event: "error", listener: (error: Error) => void): void;
  }
}
