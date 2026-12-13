import { splitClaims } from "../worker/campus-script.js";

export const lineCues = line => line.match(/(?:[^。！？；，、!?;,]|(?<=\p{Nd})[,，](?=\p{Nd}))+[。！？；，、!?;,]?/gu) ?? [line];

export function trackCues(lines, claimStatus) {
  return lines.flatMap(line => splitClaims(line).flatMap(claim =>
    lineCues(claim).map(text => ({ text, status: claimStatus.get(claim) }))));
}
