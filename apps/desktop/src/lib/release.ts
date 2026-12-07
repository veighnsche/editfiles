import { version as appVersion } from "../../package.json";

/**
 * The macOS release the download page and its structured data point at. It follows the app
 * version in package.json, which the release bump changes, so the site links the new build
 * as soon as it is deployed. Publish the GitHub release before deploying the site.
 */
const version = `${appVersion}-unsigned`;

export const RELEASE = {
  version,
  tag: `v${version}`,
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
