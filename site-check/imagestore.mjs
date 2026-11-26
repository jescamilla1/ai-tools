// A folder of report images with a limit on how many and how large, because a report is
// published as one set of files.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Create (or empty) a folder and return a store that writes images into it.
 *
 * @param {string} folder
 * @param {{ maxFiles?: number, maxBytes?: number }} limits
 * @returns {{ save: (name: string, data: Buffer) => string | null, count: () => number }}
 *   `save` writes the file and returns its path relative to the folder's parent
 *   (`img/name.jpg`), or null when a limit has been reached.
 */
export function createImageStore(folder, { maxFiles = Infinity, maxBytes = Infinity } = {}) {
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  const label = path.basename(folder);
  let files = 0;
  let bytes = 0;
  return {
    save(name, data) {
      if (files >= maxFiles || bytes >= maxBytes) return null;
      fs.writeFileSync(path.join(folder, name), data);
      files++;
      bytes += data.length;
      return `${label}/${name}`;
    },
    count: () => files,
  };
}
