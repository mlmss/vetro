# Experimental ARMv7 Linux clock diagnostic

December 2026. A Frame LS03D cold boot without Samsung sign-in left
Linux wall time at 1970 although RTC had the correct date. The local
FRITZ!Box SNTP probe worked. GNU date 6.9 and hwclock --hctosys failed
with EFAULT (Bad address) in settimeofday, despite CAP_SYS_TIME.
timedatectl, Python, compiler and Toybox date/sntp were unavailable.

This standalone experiment uses ARM EABI clock_gettime (263) with no
arguments, or clock_settime (262) with one validated decimal Unix second
argument (2020 through the end of time32). Both target CLOCK_REALTIME.
It returns zero on success or the positive errno, 64 for invalid input.
It does not read or write RTC, modify secure clock, kernel, firmware,
boot configuration, accounts, certificates, or network settings.
There are no automatic writes. Do not execute with an argument until
the no-argument test works and the operator validates a fresh time.

Source is assembled using LLVM 19's ARM integrated assembler through
the C API. The builder checks no relocations and wraps the text in a
minimal static ELF32 little-endian ARM EABI5 executable with an RX load
and non-executable stack. Verified with readelf; no target execution has
been performed. SHA-256:
14228b1ff64186ae28426cb1362cd89f77aedb2e1fcd01cad0e5622b474b1c03
Size: 484 bytes.

Use only a new private temporary directory through the user's existing
authorized Vetro root shell; verify SHA-256 before running. Run with
no arguments first and delete the temporary file afterward. If the
firmware denies unsigned execution, stop: do not disable UEP, change
mount protections or bypass signature policy. No WGT installation needed
for this transient diagnostic. The current Art branch is unaffected.
