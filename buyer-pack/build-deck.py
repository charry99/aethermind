import sys, os
sys.path.insert(0, os.path.expanduser('~/workspace/.pylibs'))
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN
from reportlab.lib.pagesizes import landscape, A4
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

BASE = os.path.dirname(os.path.abspath(__file__))
GAL = os.path.join(BASE, 'gallery')
BG=(3,4,8); GOLD=(212,175,106); GOLD2=(240,217,168); PLAT=(232,236,244); SIL=(167,179,199); CY=(34,211,238)
def C(t): return RGBColor(*t)

SLIDES=[
 ("AETHERMIND NEXUS","Autonomous Agent Economy OS\nStaging build · Make an offer · Escrow transfer only","01-command-center-desktop.png"),
 ("The problem","Agent platforms show dashboards.\nBuyers cannot tell real state from animation.\nAETHERMIND proves every visual maps to a persisted record.",None),
 ("Product","27 sections: agents, missions, negotiation, alliances,\ntrust, reputation, proof, economy, security, governance,\nlicensing, integrations, admin, sale.","02-nexus-universe.png"),
 ("3D state mapping","7 modes. Nodes, routes and particles map to fields/events.\nZero events = zero particles.\nDecorative elements labelled visual-only.","05-trust-graph.png"),
 ("Mission economy","Draft to settled lifecycle with history and evidence.\nSIM-USD balanced ledger. Duplicate settlement blocked.\nSimulation only. No real funds, no mainnet.","04-missions.png"),
 ("Trust and governance","SHA-256 proof vault hash chain.\nReputation from reviewed verified outcomes.\nEmergency stop blocks execution.","08-proof-vault.png"),
 ("Security","Phase 16 audit: PASS WITH FINDINGS.\n5 high findings fixed, live retested.\nMFA, lockout, HttpOnly cookies, CSRF, CSP, SSRF defenses.","07-security.png"),
 ("Integration gateway","A2A / MCP / OpenAPI / signed webhook parsers.\nIdentity challenge, negotiation lifecycle, replay protection.\nFixture-tested only. No live peer contacted.","09-integration-gateway.png"),
 ("Engineering proof","116/116 local tests, 0 skipped.\nMigrations 0001-0008 with rollbacks.\nBackup/restore drills, durable jobs with fencing.","10-observability.png"),
 ("Honest limits","$0 revenue. No claimed users. Not production-ready.\nPhases 18-19 local, not deployed.\nExternal audit, legal, live email remain buyer gates.",None),
 ("What transfers","Code, docs, tests, buyer pack, gallery, sale page.\nNever secrets, backups or personal data.\nBuyer re-deploys and rotates all credentials.",None),
 ("Make an offer","No asking price set. Escrow only.\nTransfer after cleared payment.\nAlex · Telegram @alexagent987 · alexagent690@gmail.com","11-mobile.png"),
]

prs=Presentation(); prs.slide_width=Inches(13.333); prs.slide_height=Inches(7.5)
blank=prs.slide_layouts[6]
for title,body,img in SLIDES:
    s=prs.slides.add_slide(blank)
    sh=s.shapes.add_shape(1,0,0,prs.slide_width,prs.slide_height)
    sh.fill.solid(); sh.fill.fore_color.rgb=C(BG); sh.line.fill.background()
    bar=s.shapes.add_shape(1,Inches(.6),Inches(.55),Inches(1.1),Pt(3))
    bar.fill.solid(); bar.fill.fore_color.rgb=C(GOLD); bar.line.fill.background()
    tx=s.shapes.add_textbox(Inches(.6),Inches(.8),Inches(6.6),Inches(1.4)).text_frame; tx.word_wrap=True
    p=tx.paragraphs[0]; p.text=title.upper(); p.font.size=Pt(34); p.font.bold=True; p.font.color.rgb=C(GOLD2); p.font.name='Arial'
    tx=s.shapes.add_textbox(Inches(.6),Inches(2.3),Inches(6.4),Inches(4)).text_frame; tx.word_wrap=True
    for i,line in enumerate(body.split('\n')):
        p=tx.paragraphs[0] if i==0 else tx.add_paragraph()
        p.text=line; p.font.size=Pt(19); p.font.color.rgb=C(PLAT); p.font.name='Arial'; p.space_after=Pt(10)
    tx=s.shapes.add_textbox(Inches(.6),Inches(6.9),Inches(12),Inches(.4)).text_frame
    p=tx.paragraphs[0]; p.text='AETHERMIND NEXUS · STAGING · $0 REVENUE · SIMULATION FINANCE · PASS WITH FINDINGS'
    p.font.size=Pt(10); p.font.color.rgb=C(SIL); p.font.name='Arial'
    if img:
        path=os.path.join(GAL,img)
        if os.path.exists(path):
            s.shapes.add_picture(path,Inches(7.6),Inches(.8),width=Inches(5.1),height=Inches(5.6))
prs.save(os.path.join(BASE,'AETHERMIND-buyer-deck.pptx'))

W,H=landscape(A4)
cv=canvas.Canvas(os.path.join(BASE,'AETHERMIND-buyer-deck.pdf'),pagesize=landscape(A4))
for title,body,img in SLIDES:
    cv.setFillColorRGB(*[x/255 for x in BG]); cv.rect(0,0,W,H,fill=1,stroke=0)
    cv.setFillColorRGB(*[x/255 for x in GOLD]); cv.rect(42,H-48,78,3,fill=1,stroke=0)
    cv.setFillColorRGB(*[x/255 for x in GOLD2]); cv.setFont('Helvetica-Bold',27)
    cv.drawString(42,H-92,title.upper()[:42])
    cv.setFillColorRGB(*[x/255 for x in PLAT]); cv.setFont('Helvetica',15)
    y=H-140
    for line in body.split('\n'):
        cv.drawString(42,y,line[:58]); y-=26
    cv.setFillColorRGB(*[x/255 for x in SIL]); cv.setFont('Helvetica',8)
    cv.drawString(42,28,'AETHERMIND NEXUS - STAGING - $0 REVENUE - SIMULATION FINANCE - PASS WITH FINDINGS')
    if img and os.path.exists(os.path.join(GAL,img)):
        cv.drawImage(ImageReader(os.path.join(GAL,img)),W-385,70,width=345,height=390,preserveAspectRatio=True,mask='auto')
    cv.showPage()
cv.save()

# One-pager PDF A4 portrait
W,H=A4
cv=canvas.Canvas(os.path.join(BASE,'AETHERMIND-one-pager.pdf'),pagesize=A4)
cv.setFillColorRGB(*[x/255 for x in BG]); cv.rect(0,0,W,H,fill=1,stroke=0)
cv.setFillColorRGB(*[x/255 for x in GOLD]); cv.rect(42,H-52,78,3,fill=1,stroke=0)
cv.setFillColorRGB(*[x/255 for x in GOLD2]); cv.setFont('Helvetica-Bold',25); cv.drawString(42,H-92,'AETHERMIND NEXUS')
cv.setFillColorRGB(*[x/255 for x in SIL]); cv.setFont('Helvetica',12)
cv.drawString(42,H-114,'Autonomous Agent Economy OS - Staging build - Make an offer')
lines=["Premium multi-tenant command center: agent identity, missions, negotiation,",
"proof, reputation, governance and simulation finance in a living 3D universe",
"driven by real workspace records. No fake activity.","","PROOF POINTS",
"- 116/116 local tests, 0 skipped. Live staging Phase 17.",
"- 27 sections, 7 state-mapped 3D modes, Orbitron NEXUS design.",
"- Phase 16 audit PASS WITH FINDINGS, 5 highs fixed and live retested.",
"- Worker + D1, migrations 0001-0008 with rollbacks, backup drills.",
"- MFA, lockout, HttpOnly cookies, CSRF, CSP, SSRF defenses.",
"- A2A/MCP/OpenAPI gateway fixture-tested. No live peer claim.","","HONEST LIMITS",
"- $0 revenue, no claimed users, no customers.",
"- SIM-USD only. No mainnet, no real funds.",
"- Phases 18-19 local. Not production-ready.","","TERMS",
"Make an offer. No asking price. Escrow only, transfer after cleared payment.",
"Secrets and personal data never transfer. No revenue guaranteed.","","Alex - Telegram @alexagent987 - alexagent690@gmail.com",
"Live staging: aethermind-staging.alexagent690.workers.dev"]
cv.setFillColorRGB(*[x/255 for x in PLAT]); cv.setFont('Helvetica',12.5); y=H-150
for line in lines:
    if line.isupper() and line: cv.setFillColorRGB(*[x/255 for x in GOLD]); cv.setFont('Helvetica-Bold',13)
    else: cv.setFillColorRGB(*[x/255 for x in PLAT]); cv.setFont('Helvetica',12.5)
    cv.drawString(42,y,line); y-=21
img=os.path.join(GAL,'02-nexus-universe.png')
if os.path.exists(img): cv.drawImage(ImageReader(img),42,42,width=W-84,height=190,preserveAspectRatio=True,mask='auto')
cv.save()
print('deck pptx/pdf + one-pager pdf built, slides',len(SLIDES))
