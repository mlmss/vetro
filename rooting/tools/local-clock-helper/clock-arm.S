.syntax unified
.arm
.text
.global _start
.type _start,%function
_start:
    ldr r4,[sp]
    cmp r4,#1
    beq read_clock
    cmp r4,#2
    bne bad
    ldr r4,[sp,#8]
    ldrb r2,[r4]
    cmp r2,#49
    blo bad
    cmp r2,#50
    bhi bad
    mov r5,#0
    mov r6,#0
digits:
    ldrb r2,[r4],#1
    cmp r2,#0
    beq parsed
    cmp r2,#48
    blo bad
    cmp r2,#57
    bhi bad
    cmp r6,#10
    bhs bad
    sub r2,r2,#48
    mov r3,#10
    mla r5,r3,r5,r2
    add r6,r6,#1
    b digits
parsed:
    cmp r6,#10
    bne bad
    ldr r2,=1577836800
    cmp r5,r2
    blo bad
    ldr r2,=2147483647
    cmp r5,r2
    bhi bad
    sub sp,sp,#8
    str r5,[sp]
    mov r2,#0
    str r2,[sp,#4]
    mov r0,#0
    mov r1,sp
    movw r7,#262
    svc #0
    b finish
read_clock:
    sub sp,sp,#8
    mov r0,#0
    mov r1,sp
    movw r7,#263
    svc #0
finish:
    cmp r0,#0
    rsblt r0,r0,#0
    mov r7,#1
    svc #0
bad:
    mov r0,#64
    mov r7,#1
    svc #0
.ltorg
.size _start,.-_start
