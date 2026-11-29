import net from "node:net";

export function probeTcp(host: string, port: number, timeoutMs = 2000): Promise<"online" | "offline"> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: "online" | "offline") => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(status);
    };
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish("online"));
    socket.once("timeout", () => finish("offline"));
    socket.once("error", () => finish("offline"));
  });
}
