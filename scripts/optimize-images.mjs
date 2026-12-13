// src/assets 以下の JPG / PNG を最適化して、同じパス・同じファイル名で上書きする。
//
// - EXIF の向き情報に従って回転（.rotate()）してから処理する
// - 長辺 2000px を超える画像だけ縮小する（小さい画像は拡大しない）
// - EXIF（GPS を含む）・XMP・IPTC などのメタデータは書き出さない
// - JPG は品質 85（mozjpeg）、PNG は可逆圧縮のみ
//
// 新しい画像を追加したときにもう一度実行しても劣化が積み重ならないよう、
// 最適化済み（長辺 2000px 以下でメタデータなし）の JPG はスキップする。
// PNG は可逆なので再圧縮し、小さくなったときだけ書き戻す。
//
// 使い方:
//   npm run optimize:images                 # src/assets 以下すべて
//   npm run optimize:images -- path/to/dir  # ディレクトリやファイルを指定
import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const MAX_SIDE = 2000;
const JPEG_QUALITY = 85;
const DEFAULT_TARGETS = ["src/assets"];
const JPEG_EXT = new Set([".jpg", ".jpeg"]);
const PNG_EXT = new Set([".png"]);

async function collect(target) {
  const info = await stat(target);
  if (info.isFile()) return [target];
  const out = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) out.push(...(await collect(full)));
    else out.push(full);
  }
  return out;
}

function hasMetadata(meta) {
  return Boolean(
    meta.exif ||
      meta.xmp ||
      meta.iptc ||
      (meta.comments && meta.comments.length > 0) ||
      (meta.orientation && meta.orientation !== 1),
  );
}

const formatBytes = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

async function optimize(file) {
  const ext = path.extname(file).toLowerCase();
  const isJpeg = JPEG_EXT.has(ext);
  const input = await readFile(file);
  const meta = await sharp(input).metadata();

  // 回転しても長辺の長さは変わらないので、そのまま比較してよい
  const needsResize = Math.max(meta.width, meta.height) > MAX_SIDE;
  const needsStrip = hasMetadata(meta);

  if (isJpeg && !needsResize && !needsStrip) {
    return { file, status: "skip", before: input.length, after: input.length };
  }

  // sharp は withMetadata() などを呼ばない限りメタデータを書き出さない
  let pipeline = sharp(input).rotate();
  if (needsResize) {
    pipeline = pipeline.resize({
      width: MAX_SIDE,
      height: MAX_SIDE,
      fit: "inside",
      withoutEnlargement: true,
    });
  }
  pipeline = isJpeg
    ? pipeline.jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    : pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });

  const output = await pipeline.toBuffer();

  // 縮小もメタデータ削除も不要な PNG は、小さくなったときだけ書き戻す
  if (!needsResize && !needsStrip && output.length >= input.length) {
    return { file, status: "skip", before: input.length, after: input.length };
  }

  // 途中で失敗しても元画像が壊れないよう、一時ファイルに書いてから置き換える
  const tmp = `${file}.optimizing`;
  await writeFile(tmp, output);
  await rename(tmp, file);
  return { file, status: "optimized", before: input.length, after: output.length };
}

const targets = process.argv.slice(2);
const files = (await Promise.all((targets.length ? targets : DEFAULT_TARGETS).map(collect)))
  .flat()
  .filter((f) => {
    const ext = path.extname(f).toLowerCase();
    return JPEG_EXT.has(ext) || PNG_EXT.has(ext);
  })
  .sort();

let before = 0;
let after = 0;
let optimized = 0;
let failed = 0;

// 写真は1枚でもメモリを多く使うため、1枚ずつ順番に処理する
for (const file of files) {
  try {
    const result = await optimize(file);
    before += result.before;
    after += result.after;
    if (result.status === "optimized") {
      optimized += 1;
      console.log(`✔ ${file}  ${formatBytes(result.before)} → ${formatBytes(result.after)}`);
    }
  } catch (error) {
    failed += 1;
    console.error(`✖ ${file}: ${error.message}`);
  }
}

console.log(
  `\n${files.length} 枚中 ${optimized} 枚を最適化、${files.length - optimized - failed} 枚はスキップ` +
    `（合計 ${formatBytes(before)} → ${formatBytes(after)}）`,
);
if (failed > 0) {
  console.error(`${failed} 枚の処理に失敗しました`);
  process.exitCode = 1;
}
