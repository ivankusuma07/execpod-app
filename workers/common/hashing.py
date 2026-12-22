"""Decision 7: keccak256 over the exact canonical bytes, hex with 0x prefix (matches viem keccak256)."""

from Crypto.Hash import keccak


def keccak256_hex(data: bytes) -> str:
    h = keccak.new(digest_bits=256)
    h.update(data)
    return "0x" + h.hexdigest()
