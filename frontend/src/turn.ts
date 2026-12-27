import * as THREE from "three";

type Rot = [number, number, number];
const rad = THREE.MathUtils.degToRad, deg = THREE.MathUtils.radToDeg;

/** A quarter turn as the person sees it: about a fixed axis of the room, whatever way the part is turned already. The app keeps
 *  rotations as "about X, then Y, then Z", so the result is worked out as a matrix and read back in that form. */
export function quarterTurn(rotation: Rot, axis: "x" | "y" | "z"): Rot {
  const now = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rad(rotation[0]), rad(rotation[1]), rad(rotation[2]), "ZYX"));
  const step = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(+(axis === "x"), +(axis === "y"), +(axis === "z")), Math.PI / 2);
  const e = new THREE.Euler().setFromRotationMatrix(step.multiply(now), "ZYX");
  return [e.x, e.y, e.z].map((v) => ((Math.round(deg(v) * 100) / 100) % 360 + 360) % 360) as Rot;
}
