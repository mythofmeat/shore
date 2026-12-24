export interface DesktopBridge {
  connect(address: string): Promise<string | null>;
  cancel(): void;
  retry(): void;
  edit(): void;
}
