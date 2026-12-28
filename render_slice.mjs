#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';

const part = Number(process.argv[2]);
const totalParts = Number(process.argv[3]);
const outMp4 = path.resolve(process.argv[4]);
const tl = JSON.parse(fs.readFileSync('timeline_v6.json', 'utf8'));
const fps = 60;
const totalFrames = Math.round(tl.total_dur * fps);
const f0 = Math.floor((totalFrames * part) / totalParts);
const f1 = Math.floor((totalFrames * (part + 1)) / totalParts);
fs.mkdirSync(path.dirname(outMp4), { recursive: true });

const htmlBytes = fs.readFileSync('index.html');
const tlJsBytes = Buffer.from('window.__TIMELINE_V6__ = ' + JSON.stringify(tl) + ';', 'utf8');
const fontMap = {
  '/fonts/HindSiliguri-Regular.ttf': fs.readFileSync('fonts/HindSiliguri-Regular.ttf'),
  '/fonts/HindSiliguri-SemiBold.ttf': fs.readFileSync('fonts/HindSiliguri-SemiBold.ttf'),
  '/fonts/HindSiliguri-Bold.ttf': fs.readFileSync('fonts/HindSiliguri-Bold.ttf'),
  '/fonts/NotoSerifBengali.ttf': fs.readFileSync('fonts/NotoSerifBengali.ttf'),
};

const server = http.createServer((req, res) => {
  const u = (req.url || '/').split('?')[0];
  if (u === '/' || u === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlBytes);
  } else if (u === '/timeline_v6.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(tlJsBytes);
  } else if (fontMap[u]) {
    res.writeHead(200, { 'Content-Type': 'font/ttf' });
    res.end(fontMap[u]);
  } else {
    res.writeHead(404); res.end();
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--disable-background-timer-throttling'],
});
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);

const cdp = await ctx.newCDPSession(page);
const ff = spawn('ffmpeg', [
  '-y', '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(fps), '-i', 'pipe:0',
  '-vf', 'scale=in_range=full:out_range=tv:in_color_matrix=bt709:out_color_matrix=bt709,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-bf', '0',
  '-movflags', '+write_colr', outMp4,
], { stdio: ['pipe', 'ignore', 'pipe'] });
let ffErr = '';
ff.stderr.on('data', d => { ffErr += d.toString().slice(-600); });

const t0 = Date.now();
for (let f = f0; f < f1; f++) {
  const t = f / fps;
  await page.evaluate((ts) => { window.__seekTo(ts); }, t);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const buf = Buffer.from(data, 'base64');
  if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
}
ff.stdin.end();
const [code] = await once(ff, 'close');
await browser.close();
server.close();
if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${ffErr}`);
console.log(`V6 Slice ${part}/${totalParts} [${f0}..${f1}) of ${totalFrames}f done in ${((Date.now()-t0)/1000).toFixed(1)}s`);
