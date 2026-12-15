/** Internal transport ownership, shared by all generic instance proxy modes.
 * Dedicated managed transports own private endpoints; no caller header can
 * change this classification. This is not an independently versioned wire API. */
export type InstanceEndpointAccess =
  | "generic"
  | "remote-desktop-private"
  | "thctl-instance-private"
  | "ai-session-color-tag-action"
  | "ai-session-pin-action"
  | "invalid";

function hasEncodedDotSegment(path: string) {
  for (const rawSegment of path.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return true;
    }
    if (decoded.split(/[\\/]/).some((segment) => segment === "." || segment === "..")) return true;
  }
  return false;
}

export function instanceEndpointAccess(input: string): InstanceEndpointAccess {
  try {
    if (!input.startsWith("/") || input.startsWith("//") || input.includes("\\") || /%25/i.test(input)) return "invalid";
    const rawPath = input.split(/[?#]/, 1)[0] || "";
    if (hasEncodedDotSegment(rawPath)) return "invalid";
    const url=new URL(input,"http://instance.invalid");
    if(url.origin!=="http://instance.invalid" || url.hash)return "invalid";
    const segments=decodeURIComponent(url.pathname).split("/").filter(Boolean);
    if(segments.some(segment=>segment==="."||segment===".."))return "invalid";
    const family=["api","internal","remote-desktop"];
    if (family.every((part,index)=>segments[index]===part)) return "remote-desktop-private";
    // Managed thctl endpoints carry verified Control Plane and user identity.
    // They must never be reachable through the caller-controlled generic proxy.
    if (segments[0]==="api" && segments[1]==="thctl-instance-connections") return "thctl-instance-private";
    if (segments[0]==="api" && segments[1]==="internal" && (segments[2]==="thctl-instance-connection" || segments[2]==="thctl-instance-http")) return "thctl-instance-private";
    if (segments[0] === "api" && segments[1] === "ai-sessions" && segments[3] === "color-tags") return "ai-session-color-tag-action";
    if (segments[0] === "api" && segments[1] === "ai-sessions" && segments[3] === "pinned") return "ai-session-pin-action";
    return "generic";
  }catch{return "invalid";}
}
