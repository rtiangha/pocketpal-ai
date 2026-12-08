// Brings up the Adreno OpenCL driver that the app bundles (assets/opencl/arm64-v8a, staged into
// files/opencl/arm64-v8a by OpenClDriverManager) and hands it to llama.rn's OpenCL ICD loader.
//
// Why this is needed: the phone's own OpenCL driver cannot build the kernels llama.cpp needs, and
// an app cannot simply dlopen() a vendor driver, because the linker's namespaces keep it from
// resolving the system libraries the driver depends on. So:
//   1. A private linker namespace is created with linkernsbypass, with the bundle directory first
//      on its search path and links to the default and vendor namespaces.
//   2. The bundled libraries are loaded into it by absolute path, dependencies first. This must
//      not be done by name: a name lookup finds the phone's identically named, already loaded copy
//      in the vendor namespace before it ever searches the bundle.
//   3. The driver loads libgsl.so and libCB.so through android_load_sphal_library(), which would
//      fetch the phone's copies. That import (in libOpenCL_adreno.so and libCB.so) is rewritten in
//      the GOT to sphalOverride(), which resolves the file from the bundle instead.
// llama.rn's ICD loader reaches this through pocketpal_open_bundled_icd_driver() (exported at the
// bottom), which it finds by name in this library. If any of it fails the function returns null,
// the loader finds no OpenCL platform, and llama.cpp runs on the CPU.
//
// Built only for arm64-v8a (linkernsbypass requires it); other ABIs get a stub that returns null.

#include <android/log.h>

#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <string>

#define BUNDLE_TAG "PocketPalOpenCL"

#ifdef POCKETPAL_BUNDLE_ENABLED

#include <dlfcn.h>
#include <elf.h>
#include <link.h>
#include <sys/mman.h>
#include <unistd.h>

#include <cstring>
#include <map>
#include <mutex>
#include <vector>

#include <android_linker_ns.h>

namespace {

void logf(int priority, const char* fmt, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    __android_log_write(priority, BUNDLE_TAG, buf);
}

android_namespace_t* g_ns = nullptr;
std::string g_bundleDir;

void* loadBundleLib(const std::string& name);

// Resolves a library the driver asks for through android_load_sphal_library. Anything shipped in
// the bundle is loaded from the bundle by absolute path; the rest comes from the system.
void* sphalLoader(const char* name, int flags) {
    void* h = nullptr;
    const bool inBundle = access((g_bundleDir + "/" + name).c_str(), R_OK) == 0;
    if (inBundle) {
        h = loadBundleLib(name);
    } else {
        h = linkernsbypass_namespace_dlopen(name, flags, g_ns);
    }
    const char* err = h ? nullptr : dlerror();
    logf(h ? ANDROID_LOG_INFO : ANDROID_LOG_WARN, "sphal load request '%s' -> %s (%s)%s%s", name,
         h ? "ok" : "FAILED", inBundle ? "bundle" : "system", h ? "" : ": ", err ? err : "");
    return h;
}

bool readWholeFile(const std::string& path, std::vector<uint8_t>& out) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (n <= 0) { fclose(f); return false; }
    out.resize(static_cast<size_t>(n));
    size_t got = fread(out.data(), 1, out.size(), f);
    fclose(f);
    return got == out.size();
}

// Offsets (relative to the load bias) of every GOT slot through which the ELF file at `path`
// imports `symName`, read from its .rela.plt / .rela.dyn relocations.
std::vector<uint64_t> importSlots(const std::string& path, const char* symName) {
    std::vector<uint64_t> slots;
    std::vector<uint8_t> f;
    if (!readWholeFile(path, f) || f.size() < sizeof(Elf64_Ehdr)) return slots;
    auto* eh = reinterpret_cast<const Elf64_Ehdr*>(f.data());
    if (memcmp(eh->e_ident, ELFMAG, SELFMAG) != 0 || eh->e_ident[EI_CLASS] != ELFCLASS64) return slots;
    if (eh->e_phoff + static_cast<uint64_t>(eh->e_phnum) * sizeof(Elf64_Phdr) > f.size()) return slots;
    auto* ph = reinterpret_cast<const Elf64_Phdr*>(f.data() + eh->e_phoff);

    auto vaToOff = [&](uint64_t va) -> int64_t {
        for (int i = 0; i < eh->e_phnum; ++i) {
            if (ph[i].p_type == PT_LOAD && va >= ph[i].p_vaddr && va < ph[i].p_vaddr + ph[i].p_filesz) {
                return static_cast<int64_t>(ph[i].p_offset + (va - ph[i].p_vaddr));
            }
        }
        return -1;
    };

    const Elf64_Phdr* dynPh = nullptr;
    for (int i = 0; i < eh->e_phnum; ++i) if (ph[i].p_type == PT_DYNAMIC) dynPh = &ph[i];
    if (!dynPh || dynPh->p_offset + dynPh->p_filesz > f.size()) return slots;

    uint64_t symtab = 0, strtab = 0, jmprel = 0, pltrelsz = 0, rela = 0, relasz = 0;
    auto* dyn = reinterpret_cast<const Elf64_Dyn*>(f.data() + dynPh->p_offset);
    for (size_t i = 0; i < dynPh->p_filesz / sizeof(Elf64_Dyn) && dyn[i].d_tag != DT_NULL; ++i) {
        switch (dyn[i].d_tag) {
            case DT_SYMTAB: symtab = dyn[i].d_un.d_ptr; break;
            case DT_STRTAB: strtab = dyn[i].d_un.d_ptr; break;
            case DT_JMPREL: jmprel = dyn[i].d_un.d_ptr; break;
            case DT_PLTRELSZ: pltrelsz = dyn[i].d_un.d_val; break;
            case DT_RELA: rela = dyn[i].d_un.d_ptr; break;
            case DT_RELASZ: relasz = dyn[i].d_un.d_val; break;
            default: break;
        }
    }
    int64_t symOff = vaToOff(symtab), strOff = vaToOff(strtab);
    if (symOff < 0 || strOff < 0) return slots;

    auto scan = [&](uint64_t va, uint64_t size) {
        int64_t off = vaToOff(va);
        if (off < 0 || static_cast<uint64_t>(off) + size > f.size()) return;
        auto* r = reinterpret_cast<const Elf64_Rela*>(f.data() + off);
        for (size_t i = 0; i < size / sizeof(Elf64_Rela); ++i) {
            uint32_t type = ELF64_R_TYPE(r[i].r_info);
            if (type != R_AARCH64_JUMP_SLOT && type != R_AARCH64_GLOB_DAT && type != R_AARCH64_ABS64) continue;
            uint32_t sym = ELF64_R_SYM(r[i].r_info);
            if (sym == 0) continue;
            auto* s = reinterpret_cast<const Elf64_Sym*>(f.data() + symOff + static_cast<uint64_t>(sym) * sizeof(Elf64_Sym));
            const char* name = reinterpret_cast<const char*>(f.data() + strOff + s->st_name);
            if (strcmp(name, symName) == 0) slots.push_back(r[i].r_offset);
        }
    };
    scan(jmprel, pltrelsz);
    scan(rela, relasz);
    return slots;
}

// DT_NEEDED names of the ELF file at `path`.
std::vector<std::string> neededLibs(const std::string& path) {
    std::vector<std::string> needed;
    std::vector<uint8_t> f;
    if (!readWholeFile(path, f) || f.size() < sizeof(Elf64_Ehdr)) return needed;
    auto* eh = reinterpret_cast<const Elf64_Ehdr*>(f.data());
    if (memcmp(eh->e_ident, ELFMAG, SELFMAG) != 0 || eh->e_ident[EI_CLASS] != ELFCLASS64) return needed;
    if (eh->e_phoff + static_cast<uint64_t>(eh->e_phnum) * sizeof(Elf64_Phdr) > f.size()) return needed;
    auto* ph = reinterpret_cast<const Elf64_Phdr*>(f.data() + eh->e_phoff);
    auto vaToOff = [&](uint64_t va) -> int64_t {
        for (int i = 0; i < eh->e_phnum; ++i) {
            if (ph[i].p_type == PT_LOAD && va >= ph[i].p_vaddr && va < ph[i].p_vaddr + ph[i].p_filesz) {
                return static_cast<int64_t>(ph[i].p_offset + (va - ph[i].p_vaddr));
            }
        }
        return -1;
    };
    const Elf64_Phdr* dynPh = nullptr;
    for (int i = 0; i < eh->e_phnum; ++i) if (ph[i].p_type == PT_DYNAMIC) dynPh = &ph[i];
    if (!dynPh || dynPh->p_offset + dynPh->p_filesz > f.size()) return needed;
    auto* dyn = reinterpret_cast<const Elf64_Dyn*>(f.data() + dynPh->p_offset);
    uint64_t strtab = 0;
    std::vector<uint64_t> nameOffs;
    for (size_t i = 0; i < dynPh->p_filesz / sizeof(Elf64_Dyn) && dyn[i].d_tag != DT_NULL; ++i) {
        if (dyn[i].d_tag == DT_STRTAB) strtab = dyn[i].d_un.d_ptr;
        if (dyn[i].d_tag == DT_NEEDED) nameOffs.push_back(dyn[i].d_un.d_val);
    }
    int64_t strOff = vaToOff(strtab);
    if (strOff < 0) return needed;
    for (uint64_t o : nameOffs) {
        if (static_cast<uint64_t>(strOff) + o < f.size()) {
            needed.push_back(reinterpret_cast<const char*>(f.data() + strOff + o));
        }
    }
    return needed;
}

std::map<std::string, void*> g_bundleHandles;

// Loads a bundled library into the namespace by absolute path, after the bundled libraries it
// needs. Loading dependencies first matters: the linker resolves a dependency by soname and
// would otherwise pick the phone's identically named, already loaded copy.
void* loadBundleLib(const std::string& name) {
    auto it = g_bundleHandles.find(name);
    if (it != g_bundleHandles.end()) return it->second;
    const std::string full = g_bundleDir + "/" + name;
    if (access(full.c_str(), R_OK) != 0) return nullptr;  // not part of the bundle
    g_bundleHandles[name] = nullptr;                       // guards against dependency cycles
    for (const auto& dep : neededLibs(full)) loadBundleLib(dep);
    // RTLD_NODELETE: the driver keeps global state (GPU file descriptors, platform objects handed
    // out to callers), so it must never be unmapped, whatever the callers do with their handles.
    void* h = linkernsbypass_namespace_dlopen(full.c_str(), RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE, g_ns);
    if (!h) {
        const char* e = dlerror();
        logf(ANDROID_LOG_WARN, "bundle load of %s FAILED: %s", name.c_str(), e ? e : "(no dlerror)");
    } else {
        logf(ANDROID_LOG_INFO, "bundle load of %s ok", name.c_str());
    }
    g_bundleHandles[name] = h;
    return h;
}

struct FindLib {
    std::string suffix;  // "/libCB.so"
    uintptr_t bias = 0;
    std::string name;
    bool found = false;
};

int findLibCb(dl_phdr_info* info, size_t, void* data) {
    auto* c = static_cast<FindLib*>(data);
    if (!info->dlpi_name) return 0;
    std::string n = info->dlpi_name;
    // Only the copy loaded from the bundle directory, never the phone's stock one.
    if (n.size() >= c->suffix.size() && n.compare(n.size() - c->suffix.size(), c->suffix.size(), c->suffix) == 0 &&
        n.find("/opencl/arm64-v8a/") != std::string::npos) {
        c->bias = info->dlpi_addr;
        c->name = n;
        c->found = true;
        return 1;
    }
    return 0;
}

void* sphalOverride(const char* path, int flags);

// Points every import of android_load_sphal_library in the bundled library `file` at
// sphalOverride, so the driver loads its siblings from the bundle instead of the system.
bool patchSphalImport(const char* file) {
    FindLib c;
    c.suffix = std::string("/") + file;
    dl_iterate_phdr(findLibCb, &c);
    if (!c.found) {
        __android_log_print(ANDROID_LOG_WARN, BUNDLE_TAG, "  GOT patch: %s not found among loaded objects", file);
        return false;
    }
    std::vector<uint64_t> slots = importSlots(g_bundleDir + "/" + file, "android_load_sphal_library");
    if (slots.empty()) {
        __android_log_print(ANDROID_LOG_INFO, BUNDLE_TAG, "  GOT patch: %s has no android_load_sphal_library import", file);
        return false;
    }
    const long pageSize = sysconf(_SC_PAGESIZE);
    int patched = 0;
    for (uint64_t off : slots) {
        uintptr_t addr = c.bias + off;
        uintptr_t page = addr & ~static_cast<uintptr_t>(pageSize - 1);
        if (mprotect(reinterpret_cast<void*>(page), pageSize, PROT_READ | PROT_WRITE) != 0) {
            __android_log_print(ANDROID_LOG_WARN, BUNDLE_TAG, "  GOT patch: mprotect failed for %s slot 0x%llx", file,
                                static_cast<unsigned long long>(off));
            continue;
        }
        *reinterpret_cast<void**>(addr) = reinterpret_cast<void*>(&sphalOverride);
        mprotect(reinterpret_cast<void*>(page), pageSize, PROT_READ);
        ++patched;
    }
    __android_log_print(ANDROID_LOG_INFO, BUNDLE_TAG, "  GOT patch: %s: %d of %zu android_load_sphal_library slot(s) redirected",
                        file, patched, slots.size());
    return patched > 0;
}

// Replacement for android_load_sphal_library(): resolve the base name in the bundle namespace
// (bundle directory first), and patch libCB.so's own imports once it is loaded.
void* sphalOverride(const char* path, int flags) {
    if (!path) return nullptr;
    const char* slash = strrchr(path, '/');
    const char* base = slash ? slash + 1 : path;
    void* h = sphalLoader(base, flags);
    if (h && strcmp(base, "libCB.so") == 0) patchSphalImport("libCB.so");
    return h;
}

// Brings the bundled stack up once and returns the dlopen handle of libOpenCL_adreno.so (an OpenCL
// ICD vendor library), or nullptr. Safe to call repeatedly and from several threads.
void* bringUpBundle(const std::string& dir) {
    static std::mutex lock;
    static void* cachedLib = nullptr;
    static bool attempted = false;
    std::lock_guard<std::mutex> guard(lock);
    if (attempted) return cachedLib;
    attempted = true;
    g_bundleDir = dir;

    if (!linkernsbypass_load_status()) {
        logf(ANDROID_LOG_ERROR, "linkernsbypass could not resolve the linker's internal functions");
        return nullptr;
    }
    android_namespace_t* ns = android_create_namespace("pocketpal-opencl", dir.c_str(), nullptr,
                                                       ANDROID_NAMESPACE_TYPE_SHARED, nullptr, nullptr);
    if (!ns) {
        logf(ANDROID_LOG_ERROR, "android_create_namespace returned null");
        return nullptr;
    }
    g_ns = ns;
    if (!linkernsbypass_link_namespace_to_default_all_libs(ns)) {
        logf(ANDROID_LOG_ERROR, "linking the bundle namespace to the default namespace failed");
        return nullptr;
    }
    for (const char* name : {"sphal", "vndk", "vndk_product", "rs"}) {
        android_namespace_t* other = android_get_exported_namespace(name);
        if (!other) {
            logf(ANDROID_LOG_INFO, "exported namespace '%s' not available", name);
        } else if (!android_link_namespaces_all_libs(ns, other)) {
            logf(ANDROID_LOG_WARN, "linking the bundle namespace to '%s' failed", name);
        }
    }

    void* lib = loadBundleLib("libOpenCL_adreno.so");
    if (!lib) return nullptr;
    // The driver loads libgsl.so/libCB.so through android_load_sphal_library(); redirect it.
    if (!patchSphalImport("libOpenCL_adreno.so")) {
        logf(ANDROID_LOG_ERROR, "could not redirect the driver's android_load_sphal_library import");
        return nullptr;
    }
    // Load the whole stack up front, dependencies first, so that every later lookup by soname
    // (libCB.so needs libgsl.so, ...) finds the bundled copy and not the phone's.
    for (const char* f : {"libgsl.so", "libadreno_utils.so", "libllvm-qcom.so", "libadreno_compiler_cl.so", "libCB.so"}) {
        if (!loadBundleLib(f)) return nullptr;
    }
    patchSphalImport("libCB.so");

    logf(ANDROID_LOG_INFO, "bundled Adreno OpenCL driver is up (%s)", dir.c_str());
    cachedLib = lib;
    return lib;
}

}  // namespace

#endif  // POCKETPAL_BUNDLE_ENABLED

// Called by llama.rn's vendored OpenCL ICD loader (its library-loading function recognises the
// vendor name "pocketpal-bundled-opencl" set through OCL_ICD_FILENAMES) to obtain the bundled
// driver instead of dlopen()ing a file. The loader runs inside librnllama, which cannot see this
// library's internals, so it finds this function by name. The driver directory comes from the
// POCKETPAL_OPENCL_DRIVER_DIR environment variable that OpenClDriverManager sets before the first
// model load. Returns the handle of libOpenCL_adreno.so, or nullptr (-> no OpenCL platform -> CPU).
extern "C" __attribute__((visibility("default"))) void* pocketpal_open_bundled_icd_driver(void) {
#ifdef POCKETPAL_BUNDLE_ENABLED
    const char* dir = getenv("POCKETPAL_OPENCL_DRIVER_DIR");
    if (!dir) {
        __android_log_write(ANDROID_LOG_WARN, BUNDLE_TAG, "POCKETPAL_OPENCL_DRIVER_DIR is not set");
        return nullptr;
    }
    void* lib = bringUpBundle(dir);
    if (!lib) {
        __android_log_write(ANDROID_LOG_WARN, BUNDLE_TAG, "bundled driver bring-up failed");
        return nullptr;
    }
    // The ICD loader treats every khrIcdOsLibraryLoad() as a dlopen() that returns a new reference
    // and dlclose()s one of them again while it registers the platform. Handing out the cached
    // handle would let that dlclose drop the only reference and unmap the driver, leaving the
    // platform pointers dangling. Opening the (already loaded) library again returns the same
    // handle with its reference count raised.
    return linkernsbypass_namespace_dlopen((g_bundleDir + "/libOpenCL_adreno.so").c_str(),
                                           RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE, g_ns);
#else
    __android_log_write(ANDROID_LOG_WARN, BUNDLE_TAG, "bundled OpenCL driver is not built for this ABI");
    return nullptr;
#endif
}
