"""Locate one line of value ink near the mapped box; keep uncertain layouts unchanged."""
import cv2


NPI_FIELDS = {'Rendering provider ID', 'Billing provider NPI', 'Service facility NPI'}
CAPTIONED = {'Patient name', 'Insured name', 'Other plan', 'Signing provider',
             'Illness date', 'Date of birth', 'Other policy / group ID', 'Insured ID',
             'City / state', 'ZIP / telephone', 'Diagnosis A', 'Diagnosis B',
             'Diagnosis C', 'Diagnosis D', 'Signature date'}
TIGHT = {'Signature date', 'Insured ID', 'Insured name', 'Patient name',
         'Signing provider', 'CPT / HCPCS', 'Days / units', 'Service date to',
         'Other plan', 'Other policy / group ID', 'Diagnosis D'}
MONEY = {'Total charge', 'Amount paid on claim'}
ALLOWED = {
    'professional': CAPTIONED | TIGHT | MONEY | NPI_FIELDS,
    'legacy': NPI_FIELDS,
    'hospital': {'Patient name', 'Patient control number', 'Insured name', 'Insured ID',
                 'Document control number', 'Patient reason for visit diagnosis',
                 'Diagnosis 1', 'Diagnosis 2', 'Diagnosis 3', 'ZIP code'},
    'payment': {'Adjustment code', 'Payment date', 'Provider number', 'Adjustment amount'},
}


def refine_box(image, box, label, layout, overlaps_above=False, shared_procedure=False):
    x0, y0, x1, y1 = box
    h, w = y1-y0, x1-x0
    height, width = image.shape
    if layout == 'professional' and label == 'Billing provider' and 40 <= h and w >= 20 and w*h <= 500000:
        # The phone number above the address sometimes descends into its top margin.
        # Require a clear gutter and evidence of several text lines below it.
        if 0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height:
            ink = (image[y0:y1, x0:x1]<180).sum(axis=1)
            gaps = []
            for i, v in enumerate(ink):
                if v <= w*.0035:
                    if not gaps or gaps[-1][1] != i:
                        gaps.append([i, i+1])
                    else:
                        gaps[-1][1] += 1
            for a, b in gaps:
                if (0 < a < .19*h and b < .3*h and b-a > .04*h and
                        sum(c>b and d-c>.01*h and d<h for c,d in gaps)>=2 and
                        image[y0:y0+a,x0:x0+w//3].min()>=180):
                    return x0, y0+(a+b)//2, x1, y1
        return box
    if h < 20 or w < 20 or h > height*.026 or w*h > 350000:
        return box
    if layout == 'professional' and label == 'ID qualifier' and 0<=x0<x1<=width and 0<=y0<y1<=height:
        # CMS-1500 box 24I has an entry above the printed NPI legend. Only
        # separate the rows when three small glyphs sit below a clear gutter.
        cell = image[y0:y1,x0:x1]
        cut = round(.65*h)
        if .65*h < w < 1.5*h and cell[cut-3:cut+3].min()>=180:
            parts=cv2.connectedComponentsWithStats((cell[cut:]<160).astype('uint8'))[2][1:]
            marks=sorted((x,cw,ch) for x,y,cw,ch,_ in parts.tolist() if ch>.13*h)
            if (len(marks)==3 and marks[0][0]<w*.20 and marks[2][0]>w*.50
                    and all(.12*w<g[1]<.32*w for g in marks[:2]) and marks[2][1]<.10*w):
                return x0,y0,x1,y0+cut
        return box
    split = layout == 'hospital' and shared_procedure and label in ('CPT / HCPCS', 'Modifiers')
    if not split and label not in ALLOWED.get(layout, ()):
        return box
    if (label == 'Adjustment amount' and not overlaps_above):
        return box
    margin = round(h*.5)
    left, top = max(x0-margin,0), max(y0-margin,0)
    roi=image[top:y1+margin,left:x1+margin]
    if not roi.size:
        return box
    mask=cv2.threshold(roi,0,255,cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU)[1]
    # Ignore ruling lines for layout only, without erasing characters in the scan.
    for kernel in [(max(60,int(w*.62)),1),(1,int(h*1.05))]:
        mask=cv2.subtract(mask,cv2.morphologyEx(mask,cv2.MORPH_OPEN,
                         cv2.getStructuringElement(cv2.MORPH_RECT,kernel)))
    stats=cv2.connectedComponentsWithStats(mask,8)[2][1:]
    if len(stats)>1000:
        return box
    if split or (layout=='hospital' and label=='ZIP code'):
        # Only split an already identified 5+2 token if the seven glyphs
        # are distinct and there is a visible space at the split point.
        marks=sorted((x+left,y+top,x+left+cw,y+top+ch) for x,y,cw,ch,_ in stats.tolist()
                     if .15*h<=cw<=.70*h and .35*h<=ch<=.82*h
                     and y0<=y+top+ch/2<=y1 and x0<=x+left+cw/2<=x1)
        if len(marks)!=(7 if split else 5):
            return box
        if (max(g[3] for g in marks)-min(g[1] for g in marks)>.82*h or
                any(not 0<=b[0]-a[2]<.30*h for a,b in zip(marks,marks[1:]))):
            return box
        if split:
            if marks[5][0]-marks[4][2]<5:
                return box
            marks=marks[:5] if label=='CPT / HCPCS' else marks[5:]
        elif (marks[0][0]-x0>.20*h or marks[-1][2]<x0+.55*w or
              any(x+left>marks[-1][2] and x+left<x1 and ch>.18*h and
                  y0<y+top+ch/2<y1 for x,y,cw,ch,_ in stats.tolist())):
            return box
        return (max(0,marks[0][0]-2),max(0,min(g[1] for g in marks)-3),
                min(width,marks[-1][2]+2),min(height,max(g[3] for g in marks)+3))
    glyphs=[]
    for x,y,cw,ch,area in stats.tolist():
        if not (.22*h<=ch<=h*.98 and max(4,h*.065)<=cw<=h*2.2 and area>=.009*h*h):
            continue
        x+=left
        y+=top
        if x0<=x+cw/2<=x1 and y0<=y+ch/2<=y1+h*.1:
            glyphs.append((x,y,x+cw,y+ch))
    if label in NPI_FIELDS:
        # Only reframe if a contiguous run of ten digit-sized components is present.
        # The number itself still has to be read independently and pass the NPI checksum.
        digits=sorted((x+left,y+top,x+left+cw,y+top+ch) for x,y,cw,ch,area in stats.tolist()
                      if .35*h<=ch<=.88*h and .10*h<=cw<=.56*h and
                      y0+.25*h<y+top+ch/2<y1+.10*h and x+left<x1)
        runs=[]
        for g in digits:
            if not runs or g[0]-runs[-1][-1][2]>.35*h:
                runs.append([])
            runs[-1].append(g)
        candidates=[run for run in runs if len(run)==10 and run[1][0]>=x0 and
                    max(g[3] for g in run)-min(g[1] for g in run)<h*.88]
        if len(candidates)!=1:
            return box
        run=candidates[0]
        return (max(0,run[0][0]-3),max(0,min(g[1] for g in run)-3),
                min(width,run[-1][2]+4),min(height,max(g[3] for g in run)+4))
    if not glyphs:
        return box
    # Most form captions sit just above the baseline. Prefer the taller line.
    anchor=max(glyphs,key=lambda b: min(b[3]-b[1],h*.65)-.55*abs((b[1]+b[3])/2-y0-.6*h))
    center=(anchor[1]+anchor[3])/2
    row=[g for g in glyphs if abs((g[1]+g[3])/2-center)<.20*h]
    if len(row)<2 and label!='Days / units':
        return box
    low=min(g[1] for g in row)
    high=max(g[3] for g in row)
    start=min(g[0] for g in row)
    end=max(g[2] for g in row)
    pad=max(3,round(.07*h))
    # Extend to catch partial first/last glyphs only when they meet the original edge.
    for x,y,cw,ch,area in stats.tolist():
        x+=left
        y+=top
        if abs(y+ch/2-center)>.20*h or ch<.27*h or ch>.9*h or cw<4 or area<.012*h*h:
            continue
        if (x<=x0<=x+cw and start-x-cw<.24*h) or (x<=x1<=x+cw and x-end<.24*h):
            start=min(x,start)
            end=max(x+cw,end)
            low=min(y,low)
            high=max(y+ch,high)
    nx0=min(x0,start-pad)
    nx1=max(x1,end+pad)
    ny0=min(y0,low-pad)
    ny1=max(y1,high+pad)
    # Leave healthy margins alone; remove intruding captions and bordering rules.
    if layout=='professional':
        if label in CAPTIONED:
            ny0=low-pad
        if label in TIGHT:
            nx0=start-pad
            nx1=end+pad
        if label in MONEY:
            # Only trim across an isolated, shorter currency symbol followed by
            # a wide space. Keep the entire following run, including punctuation.
            digits=sorted(g for g in row if g[3]-g[1]>.40*h)
            if len(digits)<4:
                return box
            symbols=[g for g in row if g[0]<x0+w*.25 and .28*h<g[3]-g[1]<=.40*h
                     and digits[-4][0]-g[2]>h]
            if len(symbols)!=1:
                return box
            marker=symbols[0]
            money=[g for g in digits if g[0]>marker[2]]
            if len(money)<4 or money[0][0]-marker[2]<h:
                return box
            # Do not cut off a sign between the marker and the first digit.
            if any(x+left>=marker[2] and x+left+cw<=money[0][0] and cw>.1*h
                   and abs(y+top+ch/2-center)<.25*h for x,y,cw,ch,_ in stats.tolist()):
                return box
            nx0=money[0][0]-pad
            nx1=money[-1][2]+pad
            ny0=min(g[1] for g in money)-pad
            ny1=max(g[3] for g in money)+pad
    if layout=='hospital':
        nx0=start-pad
        nx1=end+pad
        ny0=low-pad
        ny1=high+pad
    if layout=='payment' and label in ('Adjustment amount','Adjustment code','Payment date','Provider number'):
        ny0=low-1
        ny1=high+1
        if label=='Adjustment code':
            nx0=start-2
            nx1=end+2
    return max(0,nx0),max(0,ny0),min(width,nx1),min(height,ny1)
