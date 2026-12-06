import codama.generated.token.DataReader
import codama.generated.token.DataWriter
import java.math.BigInteger
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class DataIo128Test {
    @Test
    fun u128RoundTripLittleAndBigEndian() {
        val values = listOf(
            BigInteger.ZERO,
            BigInteger.ONE,
            BigInteger("18446744073709551616"), // 2^64
            BigInteger("340282366920938463463374607431768211455"), // 2^128 - 1
        )
        for (v in values) {
            val le = DataWriter().also { it.u128(v, bigEndian = false) }.toByteArray()
            assertEquals(16, le.size)
            assertEquals(v, DataReader(le).u128(bigEndian = false))

            val be = DataWriter().also { it.u128(v, bigEndian = true) }.toByteArray()
            assertEquals(16, be.size)
            assertContentEquals(le.reversedArray(), be)
            assertEquals(v, DataReader(be).u128(bigEndian = true))
        }
    }

    @Test
    fun u128ExactLittleEndianBytes() {
        val v = BigInteger("0102030405060708090a0b0c0d0e0f10", 16)
        val le = DataWriter().also { it.u128(v, bigEndian = false) }.toByteArray()
        val expected = byteArrayOf(16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1)
        assertContentEquals(expected, le)
    }

    @Test
    fun i128RoundTripSignedAndBoundaries() {
        val minI128 = BigInteger.ONE.shiftLeft(127).negate()
        val maxI128 = BigInteger.ONE.shiftLeft(127).subtract(BigInteger.ONE)
        val values = listOf(
            minI128,
            BigInteger.valueOf(-1_000_000_000_000L),
            BigInteger.valueOf(-1L),
            BigInteger.ZERO,
            BigInteger.ONE,
            maxI128,
        )
        for (v in values) {
            val le = DataWriter().also { it.i128(v, bigEndian = false) }.toByteArray()
            assertEquals(16, le.size)
            assertEquals(v, DataReader(le).i128(bigEndian = false))

            val be = DataWriter().also { it.i128(v, bigEndian = true) }.toByteArray()
            assertContentEquals(le.reversedArray(), be)
            assertEquals(v, DataReader(be).i128(bigEndian = true))
        }
    }

    @Test
    fun outOfRange128Throws() {
        assertFailsWith<IllegalArgumentException> {
            DataWriter().u128(BigInteger.valueOf(-1))
        }
        assertFailsWith<IllegalArgumentException> {
            DataWriter().u128(BigInteger.ONE.shiftLeft(128))
        }
        assertFailsWith<IllegalArgumentException> {
            DataWriter().i128(BigInteger.ONE.shiftLeft(127))
        }
        assertFailsWith<IllegalArgumentException> {
            DataWriter().i128(BigInteger.ONE.shiftLeft(127).negate().subtract(BigInteger.ONE))
        }
    }
}
