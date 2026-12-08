"""Compare private, source-reviewed page values without emitting claim data."""
import argparse
from collections import Counter
import json
from pathlib import Path


def normalized(value):
    return ' '.join(str(value or '').split()).casefold()


def compare(reference, run):
    expected_pages = reference['pages']
    actual_pages = {page['number']: page for page in run['pages']}
    if len(run['pages']) != len(expected_pages) or set(actual_pages) != {page['number'] for page in expected_pages}:
        raise ValueError('Page counts differ.')
    differences = 0
    for expected in expected_pages:
        actual = actual_pages[expected['number']]
        if expected['type'] != actual['type']:
            raise ValueError(f"Page {expected['number']} classification differs.")
        actual_fields = {(field['group'], field['label']): field for field in actual['fields']}
        if len(actual_fields) != len(actual['fields']):
            raise ValueError(f"Page {expected['number']} has duplicate field keys.")
        counts = Counter()
        for field in expected['fields']:
            key = (field['group'], field['label'])
            wanted = normalized(field.get('value'))
            found = actual_fields.pop(key, None)
            if found is None:
                category = 'absent'
            elif normalized(found.get('value')) == wanted:
                category = 'match'
            elif wanted and not normalized(found.get('value')):
                category = 'unfilled'
            else:
                category = 'different'
            counts[category] += 1
            if category != 'match':
                print(f"  {category}: {field['group']} / {field['label']}")
                differences += 1
        for group, label in actual_fields:
            print(f'  extra: {group} / {label}')
            counts['extra'] += 1
            differences += 1
        print(f"Page {expected['number']} ({expected['type']}): {dict(counts)}")
    return differences


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('ocr_result', type=Path)
    parser.add_argument('--max-differences', type=int, default=0)
    args = parser.parse_args()
    def load(path):
        return json.loads(path.read_text(encoding='utf-8-sig'))
    differences = compare(load(args.reference), load(args.ocr_result))
    print(f'Total differences: {differences}')
    return int(differences > args.max_differences)


if __name__ == '__main__':
    raise SystemExit(main())
