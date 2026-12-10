import { describe, expect, it } from "vitest";
import { isMirrored, joinMirror, mirrorPeer, mirrorSteps, setMirrored, type MirrorPeer } from "./mirror";

function peer(id: string, accepts = true) {
  const got: unknown[][] = [];
  const p: MirrorPeer = {
    id,
    body: () => "",
    hasUnsaved: () => false,
    docJSON: () => null,
    setDoc: () => true,
    applySteps: (steps) => {
      got.push(steps);
      return accepts;
    },
  };
  return { p, got };
}

describe("mirroring a document's two editors", () => {
  it("passes changes on only once the pair is known to match", () => {
    const a = peer("a");
    const b = peer("b");
    const leaveA = joinMirror("doc", a.p);
    expect(mirrorPeer("doc", "a")).toBeNull();
    setMirrored("doc", true);
    expect(isMirrored("doc")).toBe(false); // alone
    const leaveB = joinMirror("doc", b.p);
    expect(mirrorPeer("doc", "a")).toBe(b.p);
    mirrorSteps("doc", "a", [1]);
    expect(b.got).toEqual([]);
    setMirrored("doc", true);
    mirrorSteps("doc", "a", [1]);
    mirrorSteps("doc", "b", [2]);
    expect([b.got, a.got]).toEqual([[[1]], [[2]]]);
    // Other documents are separate.
    mirrorSteps("other", "a", [3]);
    expect(b.got.length).toBe(1);
    leaveB();
    expect(isMirrored("doc")).toBe(false);
    mirrorSteps("doc", "a", [4]);
    expect(b.got.length).toBe(1);
    leaveA();
    expect(mirrorPeer("doc", "b")).toBeNull();
  });

  it("stops when a change does not fit, and a rejoining editor must match again", () => {
    const a = peer("a");
    const b = peer("b", false);
    joinMirror("d2", a.p);
    const leaveB = joinMirror("d2", b.p);
    setMirrored("d2", true);
    mirrorSteps("d2", "a", [1]);
    expect(isMirrored("d2")).toBe(false);
    mirrorSteps("d2", "a", [2]);
    expect(b.got.length).toBe(1);
    setMirrored("d2", true);
    // The same editor registering anew (after a reload) resets the pair.
    const again = peer("b");
    joinMirror("d2", again.p);
    expect(isMirrored("d2")).toBe(false);
    // The old registration's cleanup must not remove the new one.
    leaveB();
    expect(mirrorPeer("d2", "a")).toBe(again.p);
  });
});
