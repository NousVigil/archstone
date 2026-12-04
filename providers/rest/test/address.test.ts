import { describe, it, expect } from "vitest";
import { classifyAddress, type AddressClass } from "../src/address";

const cases: [AddressClass, string[]][] = [
  ["public", ["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "192.169.0.1", "223.255.255.255"]],
  ["public", ["2606:4700:4700::1111", "2a00:1450:4001:80e::200e", "::ffff:93.184.216.34", "64:ff9b::5db8:d822"]],
  ["private", ["127.0.0.1", "127.255.255.254", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1"]],
  ["private", ["::1", "0:0:0:0:0:0:0:1", "fc00::1", "fd12:3456:789a::1", "FD12::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1"]],
  // link-local and cloud metadata
  ["refused", ["169.254.169.254", "169.254.170.2", "169.254.0.1", "100.100.100.200", "168.63.129.16", "192.0.0.192"]],
  ["refused", ["fe80::1", "febf::1", "fd00:ec2::254", "fd00:ec2::23", "fd20:ce::254", "fd00:c1::a9fe:a9fe", "fd00:42::42", "FD00:42:0:0:0:0:0:42", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe"]],
  // unspecified, multicast, reserved
  ["refused", ["0.0.0.0", "0.1.2.3", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255", "::", "ff02::1", "ff0e::1"]],
  ["refused", ["192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "192.88.99.1", "2001:db8::1", "3fff::1", "100::1", "fec0::1"]],
  // embedded-IPv4 forms
  ["refused", ["::127.0.0.1", "::a9fe:a9fe", "::ffff:0:127.0.0.1", "2002:7f00:1::1", "2002:5db8:d822::1", "2001::1"]],
  ["refused", ["64:ff9b::127.0.0.1", "64:ff9b::a9fe:a9fe", "64:ff9b::a00:1", "64:ff9b:1::5db8:d822", "64:ff9b:1:ffff::1", "::ffff:0.0.0.0"]],
  // zone ids, and things that are not an address
  ["refused", ["fe80::1%en0", "::1%lo0", "fd00::1%1", "example.com", "", "127.1", "0x7f000001", "[::1]", "1.2.3.4 "]],
];

describe("classifyAddress", () => {
  for (const [expected, addresses] of cases) {
    it(`${expected}: ${addresses.join(", ")}`, () => {
      expect(addresses.map((a) => [a, classifyAddress(a)])).toEqual(addresses.map((a) => [a, expected]));
    });
  }
});
