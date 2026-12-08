// ── AceDeck Android APK Builder (Windows / macOS / Linux) ──
// Usage: node scripts/build-android-apk.mjs [--skip-web-build]

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const ANDROID_DIR = join(ROOT, 'android');
const RELEASE_DIR = join(ROOT, 'release');
const isWin = process.platform === 'win32';
const skipWebBuild = process.argv.includes('--skip-web-build');

function findJavaHome() {
  if (process.env.JAVA_HOME && existsSync(join(process.env.JAVA_HOME, 'bin', isWin ? 'java.exe' : 'java'))) {
    return process.env.JAVA_HOME;
  }
  if (isWin) {
    const bases = [
      join(process.env.ProgramFiles || 'C:\\Program Files', 'Eclipse Adoptium'),
      join(process.env.ProgramFiles || 'C:\\Program Files', 'Java'),
      join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft'),
    ];
    for (const base of bases) {
      if (!existsSync(base)) continue;
      const dirs = readdirSync(base)
        .filter(d => /jdk[-_]?21|jdk[-_]?17/i.test(d))
        .sort()
        .reverse();
      for (const dir of dirs) {
        const candidate = join(base, dir);
        if (existsSync(join(candidate, 'bin', 'java.exe'))) {
          return candidate;
        }
      }
    }
  }
  return null;
}

function findAndroidSdk() {
  for (const key of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    if (process.env[key] && existsSync(process.env[key])) return process.env[key];
  }
  const candidates = isWin
    ? [
        join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'),
        'C:\\Android\\Sdk',
      ]
    : [
        join(process.env.HOME || '', 'Library', 'Android', 'sdk'),
        join(process.env.HOME || '', 'Android', 'Sdk'),
      ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return null;
}

function run(cmd, args, opts = {}) {
  console.log(`\n▶ ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    cwd: opts.cwd || ROOT,
    env: opts.env || process.env,
    shell: isWin,
  });
  if (res.status !== 0) {
    throw new Error(`Command failed with exit code ${res.status ?? 1}: ${cmd} ${args.join(' ')}`);
  }
}

function main() {
  const javaHome = findJavaHome();
  const androidSdk = findAndroidSdk();

  if (!javaHome) {
    console.error('❌ Java JDK 17/21 not found. Please set JAVA_HOME or install Eclipse Temurin JDK 21.');
    process.exit(1);
  }
  if (!androidSdk) {
    console.error('❌ Android SDK not found. Please set ANDROID_HOME (e.g. %LOCALAPPDATA%\\Android\\Sdk).');
    process.exit(1);
  }

  const env = {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: androidSdk,
    ANDROID_SDK_ROOT: androidSdk,
    PATH: `${join(javaHome, 'bin')}${isWin ? ';' : ':'}${join(androidSdk, 'platform-tools')}${isWin ? ';' : ':'}${process.env.PATH || ''}`,
  };

  console.log(`☕ JAVA_HOME:    ${javaHome}`);
  console.log(`🤖 ANDROID_HOME: ${androidSdk}`);

  if (!skipWebBuild) {
    run('npm', ['run', 'build'], { env });
  }
  run('npx', ['cap', 'sync', 'android'], { env });

  const gradlew = isWin ? 'gradlew.bat' : './gradlew';
  run(gradlew, ['assembleDebug'], { cwd: ANDROID_DIR, env });

  const apkSrc = join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  if (!existsSync(apkSrc)) {
    throw new Error(`Expected APK not found at ${apkSrc}`);
  }

  mkdirSync(RELEASE_DIR, { recursive: true });
  const apkDst = join(RELEASE_DIR, 'AceDeck-android.apk');
  copyFileSync(apkSrc, apkDst);

  const sizeMb = (statSync(apkDst).size / (1024 * 1024)).toFixed(2);
  console.log(`\n✅ Android APK built successfully: ${apkDst} (${sizeMb} MB)\n`);
}

main();
