# range

`src/range.mjs` exports `satisfies(version, range)` and `highest(versions, range)`.

## Versions

`MAJOR.MINOR.PATCH`, optionally followed by `-` and a prerelease made of identifiers joined with dots, such as `1.2.3-beta.4`. There is no build metadata and no leading `v`. Anything else is not a version: both functions throw a `TypeError` for it.

Order: compare major, minor and patch as numbers. With those equal, a version with a prerelease is lower than one without. Compare prereleases identifier by identifier: two numbers as numbers, two others as text by character code, and a number is lower than text. If all shared identifiers are equal, the shorter prerelease is lower.

## Ranges

A range is one or more sets separated by `||`. A version satisfies the range if it satisfies any set. A set is one or more of the following separated by spaces, and all of them must hold:

- `1.2.3`, `=1.2.3`: exactly that version.
- `>1.2.3`, `>=1.2.3`, `<1.2.3`, `<=1.2.3`.
- `1.2`, `1.2.x`, `1.2.*`, `1`, `1.x`: any version with those numbers. `*`, `x` and an empty set mean any version.
- `~1.2.3`: at least 1.2.3 and below 1.3.0. `~1.2` is the same as `1.2`, and `~1` the same as `1`.
- `^1.2.3`: at least 1.2.3 and below the next change of the leftmost number that is not zero. `^1.2.3` is below 2.0.0, `^0.2.3` below 0.3.0, `^0.0.3` below 0.0.4. Missing parts count as zero for the lower end, and if all the given numbers are zero the limit follows the last one given: `^0` is below 1.0.0, `^0.0` below 0.1.0, `^0.0.0` below 0.0.1.
- `1.2.3 - 2.3.4`: from the first to the second, both included. If the second is partial, every version with those numbers is included: `1.2.3 - 2.3` is below 2.4.0. If the first is partial, missing parts are zero.

There is no space between an operator and its version. `>`, `>=`, `<` and `<=` take full versions only. Anything else in a range is a `TypeError`.

## Prereleases

An upper limit worked out by these rules (`below 2.0.0`) also excludes prereleases of the limit itself: `2.0.0-rc.1` does not satisfy `^1.2.3`.

A version with a prerelease satisfies a set only if, besides meeting every condition, the set names a version with a prerelease and the same major, minor and patch. So `1.2.3-beta.4` satisfies `>=1.2.3-beta.2`, and `1.2.4-beta.1` does not.

## highest(versions, range)

Returns the highest version of the list that satisfies the range, or `null`.
