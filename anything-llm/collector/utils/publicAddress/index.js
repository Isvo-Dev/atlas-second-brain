// The server and the collector each have a copy of this file. A test keeps them the same.
const { BlockList, isIP } = require("node:net");

// Everything in IPv4 that is not the open internet: this computer, local networks, reserved ranges.
const CLOSED_IPV4 = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
]) {
  const [address, bits] = range.split("/");
  CLOSED_IPV4.addSubnet(address, Number(bits), "ipv4");
}
// In IPv6 only 2000::/3 is the open internet. Inside it, these can carry a local IPv4 address or are reserved.
const OPEN_IPV6 = new BlockList();
OPEN_IPV6.addSubnet("2000::", 3, "ipv6");
const CLOSED_IPV6 = new BlockList();
CLOSED_IPV6.addSubnet("2001::", 23, "ipv6");
CLOSED_IPV6.addSubnet("2001:db8::", 32, "ipv6");
CLOSED_IPV6.addSubnet("2002::", 16, "ipv6");
CLOSED_IPV6.addSubnet("3fff::", 20, "ipv6");

/**
 * Whether an IP address is on the open internet, so not this computer or a local network.
 * @param {string} ip
 */
function isPublicAddress(ip) {
  const version = isIP(ip || "");
  if (version === 4) return !CLOSED_IPV4.check(ip, "ipv4");
  if (version !== 6 || ip.includes("%")) return false;
  return OPEN_IPV6.check(ip, "ipv6") && !CLOSED_IPV6.check(ip, "ipv6");
}

function blocked(reason) {
  return Object.assign(new Error(reason), { code: "ADDRESS_BLOCKED" });
}

/** Resolves a name like dns.lookup, but refuses when any of its addresses is not public. */
function publicLookup(lookup) {
  return (host, options, done) =>
    lookup(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error);
      if (!found.length || !found.every((a) => isPublicAddress(a.address)))
        return done(blocked("This address is not on the public internet."));
      if (options.all) return done(null, found);
      return done(null, found[0].address, found[0].family);
    });
}

/** The parts of an address that can be judged without asking for its name. */
function checkedUrl(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    throw blocked("This is not a web address.");
  }
  if (!["http:", "https:"].includes(url.protocol))
    throw blocked("Only http and https addresses are allowed.");
  if (url.username || url.password)
    throw blocked("Addresses with a user name or password are not allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host))
    throw blocked("This address is not on the public internet.");
  return url;
}

module.exports = { isPublicAddress, publicLookup, checkedUrl, blocked };
