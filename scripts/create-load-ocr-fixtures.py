"""Create small synthetic CMS-1500 PDFs for the concurrent OCR workload."""
import io
import pathlib
import sys

import pypdfium2 as pdfium


def pdf_page(commands):
    stream = ('0.48 0 0 0.48 0 0 cm\n' + '\n'.join(commands)).encode('ascii')
    parts = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 345.6 414.72] '
        b'/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
        f'<< /Length {len(stream)} >>\nstream\n'.encode() + stream + b'\nendstream',
    ]
    pdf = io.BytesIO()
    pdf.write(b'%PDF-1.4\n')
    offsets = [0]
    for index, item in enumerate(parts, 1):
        offsets.append(pdf.tell())
        pdf.write(f'{index} 0 obj\n'.encode() + item + b'\nendobj\n')
    xref = pdf.tell()
    pdf.write(f'xref\n0 {len(offsets)}\n0000000000 65535 f \n'.encode())
    for offset in offsets[1:]:
        pdf.write(f'{offset:010} 00000 n \n'.encode())
    pdf.write(f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    return pdf.getvalue()


def make_fixture(index):
    surnames = ['AVERY', 'BLAKE', 'CLARK', 'DAVIS', 'EVANS', 'FROST', 'GRANT',
            'HAYES', 'IVERS', 'JONES', 'KING', 'LANE', 'MOORE', 'NASH',
            'OWENS', 'PARK', 'QUINN', 'REED', 'SHAW', 'TURNER', 'VALE']
    last = surnames[index % len(surnames)]
    patient, insured = ('RILEY', 'CASEY') if index < len(surnames) else ('JAMIE', 'TAYLOR')
    amount = f'{120 + index}.25'
    entries = [
        (60, 94, 'HEALTH INSURANCE CLAIM FORM', 19),
        (60, 114, 'APPROVED BY THE NUCC COMMITTEE 08/05', 12),
        (60, 131, 'SYNTHETIC TEST DATA', 11),
        (412, 150, f'QA{5911820+index}', 12),
        (60, 168, '2 PATIENT NAME', 12),
        (410, 168, '4 INSURED NAME', 12),
        (60, 176, f'{patient} {last}', 10),
        (412, 176, f'{insured} {last}', 10),
        (60, 584, f'01 {index%28+1:02} 26', 10),
        (187, 584, '11', 10),
        (234, 584, str(99200+index), 10),
        (424, 584, amount, 10),
        (60, 718, '25 FEDERAL TAX ID', 12),
        (431, 724, amount, 11),
    ]
    commands = [f'BT /F1 {size} Tf 1 0 0 1 {x} {864-y} Tm ({value}) Tj ET'
                for x, y, value, size in entries]
    commands.extend(f'0.55 G 0.5 w {left} {864-y} m {right} {864-y} l S'
                    for left, right, y in [(50, 665, 181), (50, 665, 573), (50, 665, 590), (50, 665, 730)])
    return pdf_page(commands)


def main():
    output = pathlib.Path(sys.argv[1])
    output.mkdir(parents=True, exist_ok=True)
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 21
    if not 1 <= count <= 42:
        raise ValueError('Create between 1 and 42 distinct fixture claims')
    for index in range(count):
        data = make_fixture(index)
        kind = 'digital' if index % 2 == 0 else 'scan'
        file = output / f'claim-{index:02}-{kind}.pdf'
        if kind == 'digital':
            file.write_bytes(data)
        else:
            with pdfium.PdfDocument(data) as source:
                page = source[0]
                bitmap = page.render(scale=3)
                bitmap.to_pil().convert('RGB').save(file, 'PDF', resolution=216)
                bitmap.close()
                page.close()


if __name__ == '__main__':
    main()
