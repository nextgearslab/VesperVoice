import { execSync } from 'node:child_process';

export interface BuildStampInfo {
  buildSha: string;
  buildTime: string;
}

function detectGitShortSha(): string {
  const envSha =
    process.env.BUILD_SHA?.trim() ||
    process.env.GIT_SHA?.trim() ||
    process.env.COMMIT_SHA?.trim() ||
    process.env.RAILWAY_GIT_COMMIT_SHA?.trim() ||
    process.env.RENDER_GIT_COMMIT?.trim() ||
    process.env.VERCEL_GIT_COMMIT_SHA?.trim() ||
    '';

  if (envSha) {
    return envSha.slice(0, 7);
  }

  try {
    const out = execSync('git rev-parse --short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    })
      .toString('utf8')
      .trim();
    if (out) return out.slice(0, 12);
  } catch {
    // Git may not be present inside minimal Docker runtime images
  }

  return 'dev';
}

const cachedBuildInfo: BuildStampInfo = {
  buildSha: detectGitShortSha(),
  buildTime: process.env.BUILD_TIME?.trim() || new Date().toISOString(),
};

export function getBuildInfo(): BuildStampInfo {
  return cachedBuildInfo;
}
