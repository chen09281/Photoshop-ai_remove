#!/usr/bin/env node
/**
 * 跨平台打包 Photoshop UXP .ccx 安装包（支持 macOS / Linux / Windows）
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const outCcx = resolve(rootDir, 'ps-ai-generative-fill.ccx');
const winAppPluginDir = resolve(rootDir, 'win-app', 'localgen_studio', 'resources', 'ps-plugin');

if (!existsSync(distDir)) {
  console.error('错误：未找到 dist 目录，请先执行 npm run build');
  process.exit(1);
}

// 同步内置到 win-app 资源目录，保证 Windows 应用内置插件始终是最新版本
if (existsSync(winAppPluginDir)) {
  rmSync(winAppPluginDir, { recursive: true, force: true });
}
mkdirSync(winAppPluginDir, { recursive: true });
cpSync(distDir, winAppPluginDir, { recursive: true });
console.log(`✅ 已同步最新 PS 插件到 win-app 内置目录: ${winAppPluginDir}`);

if (existsSync(outCcx)) {
  rmSync(outCcx, { force: true });
}

if (process.platform === 'win32') {
  const tempZip = resolve(rootDir, 'ps-ai-generative-fill.zip');
  if (existsSync(tempZip)) {
    rmSync(tempZip, { force: true });
  }
  const psCmd = `Compress-Archive -Path "${distDir}\\*" -DestinationPath "${tempZip}" -Force; Move-Item -Path "${tempZip}" -Destination "${outCcx}" -Force`;
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], {
    stdio: 'inherit',
  });
} else {
  execFileSync('zip', ['-r', outCcx, '.', '-x', '*.DS_Store'], {
    cwd: distDir,
    stdio: 'inherit',
  });
}

console.log(`✅ 已生成跨平台 UXP 安装包: ${outCcx}`);
