import { fileHeader } from './naming.js';

export function renderDataIo(programName: string, targetPackage: string, isPublic: boolean): string {
  const vis = isPublic ? '' : 'internal ';
  return `${fileHeader(programName, targetPackage, '', ['java.math.BigInteger'])}
${vis}class DataWriter {
    private var buf = ByteArray(64)
    private var size = 0

    private fun ensure(n: Int) {
        if (size + n > buf.size) buf = buf.copyOf(maxOf(buf.size * 2, size + n))
    }

    fun bytes(b: ByteArray) { ensure(b.size); b.copyInto(buf, size); size += b.size }
    fun zeros(n: Int) { ensure(n); size += n }

    private fun int(v: Long, width: Int, bigEndian: Boolean) {
        ensure(width)
        for (i in 0 until width) {
            val shift = 8 * (if (bigEndian) width - 1 - i else i)
            buf[size + i] = (v ushr shift).toByte()
        }
        size += width
    }

    private fun int128(v: BigInteger, bigEndian: Boolean) {
        ensure(16)
        for (i in 0 until 16) {
            val shift = 8 * (if (bigEndian) 15 - i else i)
            buf[size + i] = v.shiftRight(shift).toByte()
        }
        size += 16
    }

    fun u8(v: UByte) = int(v.toLong(), 1, false)
    fun i8(v: Byte) = int(v.toLong(), 1, false)
    fun u16(v: UShort, bigEndian: Boolean = false) = int(v.toLong(), 2, bigEndian)
    fun i16(v: Short, bigEndian: Boolean = false) = int(v.toLong(), 2, bigEndian)
    fun u32(v: UInt, bigEndian: Boolean = false) = int(v.toLong(), 4, bigEndian)
    fun i32(v: Int, bigEndian: Boolean = false) = int(v.toLong(), 4, bigEndian)
    fun u64(v: ULong, bigEndian: Boolean = false) = int(v.toLong(), 8, bigEndian)
    fun i64(v: Long, bigEndian: Boolean = false) = int(v, 8, bigEndian)
    fun u128(v: BigInteger, bigEndian: Boolean = false) {
        require(v >= BigInteger.ZERO && v.bitLength() <= 128) { "u128 out of range: $v" }
        int128(v, bigEndian)
    }
    fun i128(v: BigInteger, bigEndian: Boolean = false) {
        require(v >= MIN_I128 && v <= MAX_I128) { "i128 out of range: $v" }
        int128(v, bigEndian)
    }
    fun f32(v: Float, bigEndian: Boolean = false) = int(v.toRawBits().toLong(), 4, bigEndian)
    fun f64(v: Double, bigEndian: Boolean = false) = int(v.toRawBits(), 8, bigEndian)

    /** Solana's compact length: 7 bits per byte, the high bit says that more follow. */
    fun shortU16(v: UShort) {
        var rest = v.toInt()
        while (rest > 0x7F) { int((rest and 0x7F or 0x80).toLong(), 1, false); rest = rest shr 7 }
        int(rest.toLong(), 1, false)
    }

    /** A length about to be written in a prefix that stops at [max]: a longer one must fail, not wrap around. */
    fun fits(length: Int, max: Int): Int {
        require(length <= max) { "$length items or bytes, but the length prefix stops at $max" }
        return length
    }

    fun toByteArray(): ByteArray = buf.copyOf(size)

    private companion object {
        val MIN_I128: BigInteger = BigInteger.ONE.shiftLeft(127).negate()
        val MAX_I128: BigInteger = BigInteger.ONE.shiftLeft(127).subtract(BigInteger.ONE)
    }
}

${vis}class DataReader(private val data: ByteArray, private var offset: Int = 0) {
    fun hasRemaining() = offset < data.size
    fun skip(n: Int) { require(offset + n <= data.size) { "unexpected end of data" }; offset += n }
    fun bytes(n: Int): ByteArray { require(offset + n <= data.size) { "unexpected end of data" }; return data.copyOfRange(offset, offset + n).also { offset += n } }
    fun remaining(): ByteArray = bytes(data.size - offset)

    private fun int(width: Int, bigEndian: Boolean): Long {
        val b = bytes(width)
        var v = 0L
        for (i in 0 until width) {
            val byte = b[if (bigEndian) i else width - 1 - i].toLong() and 0xFF
            v = (v shl 8) or byte
        }
        return v
    }

    fun u8(): UByte = int(1, false).toUByte()
    fun i8(): Byte = int(1, false).toByte()
    fun u16(bigEndian: Boolean = false): UShort = int(2, bigEndian).toUShort()
    fun i16(bigEndian: Boolean = false): Short = int(2, bigEndian).toShort()
    fun u32(bigEndian: Boolean = false): UInt = int(4, bigEndian).toUInt()
    fun i32(bigEndian: Boolean = false): Int = int(4, bigEndian).toInt()
    fun u64(bigEndian: Boolean = false): ULong = int(8, bigEndian).toULong()
    fun i64(bigEndian: Boolean = false): Long = int(8, bigEndian)
    fun u128(bigEndian: Boolean = false): BigInteger {
        val b = bytes(16)
        return BigInteger(1, if (bigEndian) b else b.reversedArray())
    }
    fun i128(bigEndian: Boolean = false): BigInteger {
        val b = bytes(16)
        return BigInteger(if (bigEndian) b else b.reversedArray())
    }
    fun f32(bigEndian: Boolean = false): Float = Float.fromBits(int(4, bigEndian).toInt())
    fun f64(bigEndian: Boolean = false): Double = Double.fromBits(int(8, bigEndian))
    fun shortU16(): UShort {
        var v = 0
        for (i in 0 until 3) {
            val b = int(1, false).toInt()
            require(i == 0 || b != 0) { "shortU16 not in its shortest form" }
            v = v or ((b and 0x7F) shl (7 * i))
            if (b and 0x80 == 0) { require(v <= 0xFFFF) { "shortU16 out of range" }; return v.toUShort() }
        }
        error("shortU16 too long")
    }
}

/** Constant bytes from the IDL (Anchor discriminators), written in hex. */
${vis}fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
`;
}
