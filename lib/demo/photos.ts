import type { Prisma } from "@prisma/client";
import sharp from "sharp";
import { makePhotoVersions, type StoredSize } from "@/lib/files/photos";
import { objectSize, putObject } from "@/lib/files/storage";
import { SHARED_PHOTOS } from "@/lib/files/upload";

/** Drawn, so that nobody mistakes them for a real home. */
const window = (x: number, y: number, w = 130, h = 130) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#f7f4ec"/><rect x="${x + 10}" y="${y + 10}" width="${w - 20}" height="${h - 20}" fill="#3d5266"/><path d="M${x + w / 2} ${y + 10}v${h - 20}" stroke="#f7f4ec" stroke-width="8"/>`;
const tree = (x: number, y: number, r: number) =>
  `<rect x="${x - 9}" y="${y}" width="18" height="120" fill="#6d5240"/><circle cx="${x}" cy="${y - r / 3}" r="${r}" fill="#54734c"/>`;
const DRAWINGS = {
  house: `<rect width="1600" height="1067" fill="#c4d8e2"/><rect y="800" width="1600" height="267" fill="#86a070"/>
    <rect x="430" y="440" width="740" height="400" fill="#ece3d2"/><path d="M370 450 800 190l430 260z" fill="#7a4a3b"/><rect x="980" y="230" width="70" height="130" fill="#8d5a49"/>
    ${window(500, 540)}${window(970, 540)}<rect x="735" y="600" width="130" height="240" fill="#35564f"/><path d="M700 1067 750 840h100l50 227z" fill="#cfc6b4"/>${tree(240, 720, 110)}${tree(1390, 730, 90)}`,
  flats: `<rect width="1600" height="1067" fill="#d6dfe0"/><rect y="860" width="1600" height="207" fill="#5f8496"/><rect y="820" width="1600" height="60" fill="#b9b2a4"/>
    <rect x="380" y="150" width="840" height="680" fill="#c98f6c"/><rect x="350" y="130" width="900" height="34" fill="#5d4a41"/>
    ${[210, 420, 630].flatMap((y) => [450, 735, 1020].map((x) => `${window(x, y)}<rect x="${x - 18}" y="${y + 128}" width="166" height="16" fill="#4c4340"/>`)).join("")}`,
  terrace: `<rect width="1600" height="1067" fill="#e6d8c3"/><rect y="820" width="1600" height="247" fill="#a7a195"/>
    ${["#7f9a94", "#d9b98a", "#a86f5a"].map((wall, i) => `<rect x="${200 + i * 400}" y="380" width="400" height="450" fill="${wall}"/><path d="M${200 + i * 400} 380 ${400 + i * 400} 230 ${600 + i * 400} 380z" fill="#4d4a4d"/>${window(260 + i * 400, 440, 110, 120)}${window(430 + i * 400, 440, 110, 120)}${window(260 + i * 400, 620, 110, 130)}<rect x="${440 + i * 400}" y="620" width="100" height="210" fill="#2f4148"/>`).join("")}`,
  room: `<rect width="1600" height="1067" fill="#efe9de"/><rect y="780" width="1600" height="287" fill="#b98f66"/>
    <rect x="560" y="150" width="480" height="430" fill="#fbfaf6"/><rect x="585" y="175" width="430" height="380" fill="#a9c6d3"/><path d="M800 175v380M585 365h430" stroke="#fbfaf6" stroke-width="16"/>
    <rect x="200" y="620" width="620" height="230" rx="24" fill="#51706a"/><rect x="230" y="540" width="560" height="140" rx="24" fill="#5f837c"/><rect x="980" y="700" width="340" height="24" fill="#6b4c38"/><path d="M1010 724v170M1290 724v170" stroke="#6b4c38" stroke-width="18"/><path d="M1420 300v560" stroke="#403d3b" stroke-width="12"/><path d="M1340 300h160l-40-120h-80z" fill="#d8a657"/>`,
} as const;
export type Drawing = keyof typeof DRAWINGS;

const sizesOf = new Map<Drawing, Promise<Record<string, StoredSize>>>();

/** All demo workspaces show the same few files, so a stranger who starts many workspaces fills no disk with photos. */
function stored(name: Drawing): Promise<Record<string, StoredSize>> {
  const known = sizesOf.get(name);
  if (known) return known;
  const made = (async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1067" viewBox="0 0 1600 1067">${DRAWINGS[name]}</svg>`;
    const versions = await makePhotoVersions(await sharp(Buffer.from(svg)).png().toBuffer());
    const sizes: Record<string, StoredSize> = {};
    for (const version of versions) {
      const key = `${SHARED_PHOTOS}${name}-${version.name}.webp`;
      if ((await objectSize("PUBLIC", key)) === null) await putObject("PUBLIC", key, version.bytes, "image/webp");
      sizes[version.name] = { key, width: version.width, height: version.height };
    }
    return sizes;
  })();
  sizesOf.set(name, made);
  made.catch(() => sizesOf.delete(name));
  return made;
}

export async function photoRow(workspaceId: string, propertyId: string, name: Drawing, position: number) {
  const sizes = await stored(name);
  const { width, height } = sizes.large;
  const id = `${propertyId}-${position}`;
  const file = {
    ...{ id, workspaceId, visibility: "PUBLIC" as const, status: "READY" as const, key: `${SHARED_PHOTOS}${id}` },
    ...{ name: `${name}.webp`, mime: "image/webp", size: 1, width, height, sizes: sizes as unknown as Prisma.InputJsonValue },
    ...{ recordType: "property", recordId: propertyId },
  };
  return { file, photo: { workspaceId, propertyId, fileId: id, position, description: "Drawing of an example home" } };
}
