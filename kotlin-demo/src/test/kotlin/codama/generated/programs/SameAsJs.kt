package codama.generated.programs

import com.solana.transaction.TransactionInstruction
import kotlin.test.assertEquals

/** Collects every difference before failing, so one run shows them all. */
class SameAsJs private constructor() {
    private val problems = mutableListOf<String>()
    private var checks = 0

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    private fun unhex(s: String) = ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }

    fun same(what: String, expected: Any?, actual: Any?) {
        checks++
        if (expected != actual) problems += "$what\n    js:     $expected\n    kotlin: $actual"
    }

    private fun metas(ix: TransactionInstruction) = ix.accounts.map {
        it.publicKey.base58() + (if (it.isSigner) " signer" else "") + (if (it.isWritable) " writable" else "")
    }

    /** Same data and accounts as the JS client, and [parse] then rebuild gives the same instruction again. */
    fun instruction(id: String, data: String, metas: List<String>, built: TransactionInstruction, parse: ((TransactionInstruction) -> TransactionInstruction?)? = null) {
        same("$id: data", data, hex(built.data))
        same("$id: accounts", metas, metas(built))
        if (parse == null) return
        val again = parse(built)
        same("$id: parsed data", data, again?.let { hex(it.data) })
        same("$id: parsed accounts", metas, again?.let { metas(it) })
    }

    fun account(id: String, data: String, built: ByteArray, decodeAndEncode: (ByteArray) -> ByteArray) {
        same("$id: data", data, hex(built))
        same("$id: decoded", data, hex(decodeAndEncode(unhex(data))))
    }

    fun refused(what: String, block: () -> Unit) {
        same("$what: refused", true, runCatching(block).exceptionOrNull() is IllegalArgumentException)
    }

    companion object {
        fun check(block: SameAsJs.() -> Unit) {
            val run = SameAsJs().apply(block)
            println("${run.checks} checks, ${run.problems.size} differences")
            assertEquals("", run.problems.joinToString("\n"))
        }
    }
}
