/** The macOS release the download page and its structured data point at. Keep in step with the GitHub release. */
export const RELEASE = {
  version: "1.1.0-unsigned",
  tag: "v1.1.0-unsigned",
  repo: "https://github.com/veighnsche/editfiles",
  get page() {
    return `${this.repo}/releases/tag/${this.tag}`;
  },
  get dmg() {
    return `${this.repo}/releases/download/${this.tag}/EditFiles-${this.version}-aarch64.dmg`;
  },
  get zip() {
    return `${this.repo}/releases/download/${this.tag}/EditFiles-${this.version}-aarch64.zip`;
  },
} as const;
