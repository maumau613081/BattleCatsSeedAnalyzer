//! Experimental exact-key memo table for the Battle Cats route optimizer.
//!
//! This crate is deliberately not wired into the production optimizer yet.
//! The JS implementation remains the reference until the WASM backend has
//! passed runtime differential tests and a representative performance test.

use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

const FNV_OFFSET_BASIS: u64 = 0xCBF2_9CE4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01B3;

/// Deterministic hasher avoids depending on an OS random source in bare WASM.
/// Hash collisions remain safe because HashMap compares the full Vec<u32> key.
#[derive(Clone)]
struct FastHasher(u64);

impl Default for FastHasher {
    fn default() -> Self { Self(FNV_OFFSET_BASIS) }
}

impl Hasher for FastHasher {
    fn finish(&self) -> u64 { self.0 }

    fn write(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.0 ^= u64::from(*byte);
            self.0 = self.0.wrapping_mul(FNV_PRIME);
        }
    }
}

type KeyMap = HashMap<Vec<u32>, u32, BuildHasherDefault<FastHasher>>;

#[derive(Default)]
pub struct MemoTable {
    entries: KeyMap,
    max_entries: usize,
}

impl MemoTable {
    fn with_capacity(max_entries: usize) -> Self {
        Self {
            entries: HashMap::with_capacity_and_hasher(
                max_entries.min(1_000_000),
                BuildHasherDefault::default(),
            ),
            max_entries,
        }
    }

    fn get(&self, key: &[u32]) -> Option<u32> {
        // Vec<u32> implements Borrow<[u32]>, so lookup does not allocate a Vec.
        self.entries.get::<[u32]>(key).copied()
    }

    fn insert(&mut self, key: &[u32], value: u32) -> InsertResult {
        if self.entries.contains_key::<[u32]>(key) {
            return InsertResult::AlreadyPresent;
        }
        if self.entries.len() >= self.max_entries {
            return InsertResult::AtCapacity;
        }
        self.entries.insert(key.to_vec(), value);
        InsertResult::Inserted
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InsertResult {
    Inserted,
    AlreadyPresent,
    AtCapacity,
}

/// Exact population count for a sequence of 32-bit mask words.
pub fn popcount_words(words: &[u32]) -> u32 {
    words
        .iter()
        .fold(0u32, |total, word| total.saturating_add(word.count_ones()))
}

/// Allocate a zero-initialized input buffer in the module's linear memory.
/// The caller must release it with `optimizer_dealloc_words` using the same length.
#[no_mangle]
pub extern "C" fn optimizer_alloc_words(len: usize) -> *mut u32 {
    if len == 0 || len > 1_000_000 {
        return std::ptr::null_mut();
    }
    let buffer = vec![0u32; len].into_boxed_slice();
    Box::into_raw(buffer) as *mut u32
}

/// Release a buffer allocated by `optimizer_alloc_words`.
#[no_mangle]
pub unsafe extern "C" fn optimizer_dealloc_words(pointer: *mut u32, len: usize) {
    if !pointer.is_null() && len > 0 {
        // SAFETY: pointer and len must be the exact pair returned by alloc_words.
        let slice_pointer = std::ptr::slice_from_raw_parts_mut(pointer, len);
        unsafe { drop(Box::from_raw(slice_pointer)); }
    }
}

/// Create an independent memo table and return its opaque handle.
#[no_mangle]
pub extern "C" fn optimizer_memo_create(max_entries: usize) -> *mut MemoTable {
    Box::into_raw(Box::new(MemoTable::with_capacity(max_entries)))
}

/// Destroy a memo table created by `optimizer_memo_create`.
#[no_mangle]
pub unsafe extern "C" fn optimizer_memo_free(table_pointer: *mut MemoTable) {
    if !table_pointer.is_null() {
        // SAFETY: pointer must be a live handle returned by optimizer_memo_create,
        // and it must not have been freed before.
        unsafe { drop(Box::from_raw(table_pointer)); }
    }
}

/// Look up a key supplied as packed u32 words.
/// Returns the stored non-negative value, or -1 for a miss, or -2 for invalid input.
#[no_mangle]
pub unsafe extern "C" fn optimizer_memo_get(
    table_pointer: *const MemoTable,
    pointer: *const u32,
    len: usize,
) -> i32 {
    if table_pointer.is_null() || (len > 0 && pointer.is_null()) {
        return -2;
    }
    // SAFETY: caller provides a live memo handle and a readable key buffer of `len` words.
    let table = unsafe { &*table_pointer };
    let key = if len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(pointer, len) }
    };
    match table.get(key) {
        Some(value) if value <= i32::MAX as u32 => value as i32,
        Some(_) => -3,
        None => -1,
    }
}

/// Insert a key/value pair.
/// Returns 1 when inserted, 0 if the key already exists, -1 at capacity, -2 for invalid input.
#[no_mangle]
pub unsafe extern "C" fn optimizer_memo_insert(
    table_pointer: *mut MemoTable,
    pointer: *const u32,
    len: usize,
    value: u32,
) -> i32 {
    if table_pointer.is_null() || (len > 0 && pointer.is_null()) {
        return -2;
    }
    // SAFETY: caller provides a live exclusive memo handle and a readable key buffer.
    let table = unsafe { &mut *table_pointer };
    let key = if len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(pointer, len) }
    };
    match table.insert(key, value) {
        InsertResult::Inserted => 1,
        InsertResult::AlreadyPresent => 0,
        InsertResult::AtCapacity => -1,
    }
}

/// Number of entries currently stored, saturated to the wasm32 result range.
#[no_mangle]
pub unsafe extern "C" fn optimizer_memo_len(table_pointer: *const MemoTable) -> u32 {
    if table_pointer.is_null() {
        return 0;
    }
    // SAFETY: caller provides a live memo handle.
    unsafe { &*table_pointer }
        .entries
        .len()
        .min(u32::MAX as usize) as u32
}

/// Clear entries while retaining the configured capacity.
#[no_mangle]
pub unsafe extern "C" fn optimizer_memo_clear(table_pointer: *mut MemoTable) {
    if !table_pointer.is_null() {
        // SAFETY: caller provides a live exclusive memo handle.
        unsafe { &mut *table_pointer }.entries.clear();
    }
}

/// Count set bits in a packed sequence of u32 words.
#[no_mangle]
pub unsafe extern "C" fn optimizer_popcount_words(pointer: *const u32, len: usize) -> u32 {
    if len > 0 && pointer.is_null() {
        return 0;
    }
    // SAFETY: caller guarantees the input points to `len` readable u32 values.
    let words = if len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(pointer, len) }
    };
    popcount_words(words)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::hash::{BuildHasherDefault, Hash, Hasher};

    #[derive(Default)]
    struct ConstantHasher;
    impl Hasher for ConstantHasher {
        fn finish(&self) -> u64 { 7 }
        fn write(&mut self, _bytes: &[u8]) {}
    }

    #[derive(Clone, Debug, Eq)]
    struct CollisionKey(Vec<u32>);
    impl PartialEq for CollisionKey {
        fn eq(&self, other: &Self) -> bool { self.0 == other.0 }
    }
    impl Hash for CollisionKey {
        fn hash<H: Hasher>(&self, state: &mut H) { state.write_u64(7); }
    }

    #[test]
    fn popcount_handles_word_boundaries() {
        assert_eq!(popcount_words(&[]), 0);
        assert_eq!(popcount_words(&[0]), 0);
        assert_eq!(popcount_words(&[u32::MAX]), 32);
        assert_eq!(popcount_words(&[u32::MAX, u32::MAX]), 64);
        assert_eq!(popcount_words(&[0xFFFF_0000, 0x0000_FFFF, 1 << 31]), 33);
    }

    #[test]
    fn memo_lookup_uses_borrowed_slice_without_key_allocation() {
        let mut table = MemoTable::with_capacity(4);
        assert_eq!(table.insert(&[1, 2, 3, 4], 42), InsertResult::Inserted);
        assert_eq!(table.get(&[1, 2, 3, 4]), Some(42));
        assert_eq!(table.get(&[1, 2, 3, 5]), None);
    }

    #[test]
    fn memo_capacity_does_not_overwrite_existing_entries() {
        let mut table = MemoTable::with_capacity(1);
        assert_eq!(table.insert(&[10], 1), InsertResult::Inserted);
        assert_eq!(table.insert(&[10], 2), InsertResult::AlreadyPresent);
        assert_eq!(table.get(&[10]), Some(1));
        assert_eq!(table.insert(&[11], 3), InsertResult::AtCapacity);
        assert_eq!(table.get(&[11]), None);
    }

    #[test]
    fn hash_collisions_are_resolved_by_full_key_equality() {
        let mut map: HashMap<CollisionKey, u32, BuildHasherDefault<ConstantHasher>> =
            HashMap::default();
        map.insert(CollisionKey(vec![1, 2, 3]), 11);
        map.insert(CollisionKey(vec![1, 2, 4]), 22);
        assert_eq!(map.len(), 2);
        assert_eq!(map.get(&CollisionKey(vec![1, 2, 3])), Some(&11));
        assert_eq!(map.get(&CollisionKey(vec![1, 2, 4])), Some(&22));
    }

    #[test]
    fn empty_key_is_valid_and_distinct_from_nonempty_key() {
        let mut table = MemoTable::with_capacity(2);
        assert_eq!(table.insert(&[], 8), InsertResult::Inserted);
        assert_eq!(table.get(&[]), Some(8));
        assert_eq!(table.get(&[0]), None);
    }
}
