import { lookup } from "node:dns/promises";
import net from "node:net";
import { settings } from "@/lib/settings";

const internal = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) internal.addSubnet(address, prefix, "ipv4");

const globalIpv6 = new net.BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
// Documentation, and ranges that carry an IPv4 address inside them.
const wrappedIpv6 = new net.BlockList();
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) {
  wrappedIpv6.addSubnet(address, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !internal.check(address, "ipv4");
  if (family === 6) return globalIpv6.check(address, "ipv6") && !wrappedIpv6.check(address, "ipv6");
  return false;
}

/** Tests a camera's port. Internal addresses are never contacted. */
export async function probeTcp(host: string, port: number, timeoutMs = 2000): Promise<"online" | "offline" | "blocked"> {
  let address: string;
  try {
    const found = await lookup(host.replace(/^\[|\]$/g, ""), { all: true });
    if (!settings.cameraTestAllowPrivate && found.some((item) => !isPublicAddress(item.address))) return "blocked";
    address = found[0]!.address;
  } catch {
    return "offline";
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: "online" | "offline") => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(status);
    };
    // Connect to the address that was checked, so a second lookup cannot change it.
    const socket = net.connect({ host: address, port });
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish("online"));
    socket.once("timeout", () => finish("offline"));
    socket.once("error", () => finish("offline"));
  });
}
