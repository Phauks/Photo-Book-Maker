"""Spell-check with the dictionary built into Windows (the one Edge and Word use). Nothing to install.

    check(["text one", "text two"])  ->  [[{"start", "length", "word", "suggestions"}...], ...]

Uses the Windows Spell Checking API (ISpellCheckerFactory / ISpellChecker) through ctypes.
"""
import ctypes
from ctypes import HRESULT, POINTER, byref, c_void_p, wintypes

_ole32 = ctypes.OleDLL("ole32")
_ole32.CoTaskMemFree.restype = None
_ole32.CoTaskMemFree.argtypes = [c_void_p]


class _GUID(ctypes.Structure):
    _fields_ = [("d1", ctypes.c_uint32), ("d2", ctypes.c_uint16), ("d3", ctypes.c_uint16), ("d4", ctypes.c_ubyte * 8)]


def _guid(s):
    g = _GUID()
    _ole32.CLSIDFromString(wintypes.LPCWSTR("{" + s + "}"), byref(g))
    return g


_CLSID_FACTORY = _guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC")
_IID_FACTORY = _guid("8E018A9D-2415-4677-BF08-794EA61F94BB")
_REPLACE, _DELETE = 2, 3  # CORRECTIVE_ACTION: a single obvious fix / a repeated word


def _call(obj, index, *argtypes):
    """Method `index` of a COM object's vtable, as a callable taking (obj, *args)."""
    fn = ctypes.cast(obj, POINTER(POINTER(c_void_p)))[0][index]
    return ctypes.WINFUNCTYPE(HRESULT, c_void_p, *argtypes)(fn)


def _release(obj):
    if obj:
        ctypes.WINFUNCTYPE(ctypes.c_ulong, c_void_p)(ctypes.cast(obj, POINTER(POINTER(c_void_p)))[0][2])(obj)


def _strings(enum, limit=6):
    """Read up to `limit` strings from an IEnumString."""
    out, s, n = [], ctypes.c_wchar_p(), ctypes.c_ulong()
    nxt = _call(enum, 3, ctypes.c_ulong, POINTER(ctypes.c_wchar_p), POINTER(ctypes.c_ulong))
    while len(out) < limit and nxt(enum, 1, byref(s), byref(n)) == 0 and n.value:
        out.append(s.value)
        _ole32.CoTaskMemFree(ctypes.cast(s, c_void_p))
    return out


def available(lang="en-US"):
    try:
        _ole32.CoInitializeEx(None, 2)
        f = c_void_p()
        _ole32.CoCreateInstance(byref(_CLSID_FACTORY), None, 1, byref(_IID_FACTORY), byref(f))
        ok = wintypes.BOOL()
        _call(f, 4, wintypes.LPCWSTR, POINTER(wintypes.BOOL))(f, lang, byref(ok))
        _release(f)
        return bool(ok.value)
    except OSError:
        return False


def check(texts, lang="en-US"):
    """One list of problems per text. Each problem: where it is, the word, and up to six suggestions."""
    _ole32.CoInitializeEx(None, 2)  # each server thread needs COM; repeat calls are harmless
    factory, checker = c_void_p(), c_void_p()
    _ole32.CoCreateInstance(byref(_CLSID_FACTORY), None, 1, byref(_IID_FACTORY), byref(factory))
    try:
        _call(factory, 5, wintypes.LPCWSTR, POINTER(c_void_p))(factory, lang, byref(checker))
        check_fn = _call(checker, 4, wintypes.LPCWSTR, POINTER(c_void_p))
        suggest = _call(checker, 5, wintypes.LPCWSTR, POINTER(c_void_p))
        results = []
        for text in texts:
            found, errors = [], c_void_p()
            if text.strip():
                check_fn(checker, text, byref(errors))
                nxt = _call(errors, 3, POINTER(c_void_p))
                err = c_void_p()
                while nxt(errors, byref(err)) == 0 and err:
                    start, length, action, repl = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_int(), ctypes.c_wchar_p()
                    _call(err, 3, POINTER(ctypes.c_ulong))(err, byref(start))
                    _call(err, 4, POINTER(ctypes.c_ulong))(err, byref(length))
                    _call(err, 5, POINTER(ctypes.c_int))(err, byref(action))
                    # positions count UTF-16 units (as JavaScript does), not Python characters, so emoji don't shift them
                    word = text.encode("utf-16-le")[2 * start.value:2 * (start.value + length.value)].decode("utf-16-le", "replace")
                    if action.value == _DELETE:
                        sugg, kind = [""], "repeat"
                    elif action.value == _REPLACE:
                        _call(err, 6, POINTER(ctypes.c_wchar_p))(err, byref(repl))
                        sugg, kind = [repl.value or ""], "spelling"
                        _ole32.CoTaskMemFree(ctypes.cast(repl, c_void_p))
                    else:
                        enum = c_void_p()
                        suggest(checker, word, byref(enum))
                        sugg, kind = (_strings(enum) if enum else []), "spelling"
                        _release(enum)
                    found.append({"start": start.value, "length": length.value, "word": word,
                                  "kind": kind, "suggestions": sugg})
                    _release(err)
                    err = c_void_p()
                _release(errors)
            results.append(found)
        return results
    finally:
        _release(checker)
        _release(factory)


if __name__ == "__main__":
    print(available())
    for r in check(["We had a beutiful day at the the beach with Grandma.", "Halloween costumes, Thanksgiving!", ""]):
        print(r)
