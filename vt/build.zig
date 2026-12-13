const std = @import("std");

// Builds rexvt.wasm: libghostty-vt plus a small C wrapper (src/rexvt.c)
// that restores Rex's terminal snapshots, feeds the live stream, and
// flattens the render state into one buffer that JS can draw from.
pub fn build(b: *std.Build) void {
    const target = b.resolveTargetQuery(.{
        .cpu_arch = .wasm32,
        .os_tag = .freestanding,
    });
    const optimize = b.standardOptimizeOption(.{ .preferred_optimize_mode = .ReleaseSmall });

    const ghostty = b.dependency("ghostty", .{
        .target = target,
        .optimize = optimize,
    });
    // libghostty-vt exports its C API only when it is the root module, so
    // build it as the root, the way its own wasm build does, and add our C
    // wrapper to it.
    const mod = ghostty.module("ghostty-vt-c");
    mod.addCSourceFile(.{ .file = b.path("src/rexvt.c"), .flags = &.{ "-std=c11", "-Wall" } });
    mod.addIncludePath(ghostty.path("include"));

    const exe = b.addExecutable(.{ .name = "rexvt", .root_module = mod });
    exe.rdynamic = true;
    exe.entry = .disabled;
    exe.stack_size = 256 * 1024;

    const install = b.addInstallArtifact(exe, .{});
    b.getInstallStep().dependOn(&install.step);
}
