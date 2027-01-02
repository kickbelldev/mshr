/** 예시에 없는 소포들. 옛 프로그램(reference.mjs)과 같은 답인지 본다. */
import assert from "node:assert/strict";
import { parcels } from "./make.mjs";
import { quote as old } from "./reference.mjs";

export const quote = Object.fromEntries(parcels(7001, 200).map((parcel, i) => [`C-${i + 1} a parcel that is not in the examples`, ({ quote }) => assert.deepEqual(quote({ ...parcel }), old(parcel), JSON.stringify(parcel))]));
