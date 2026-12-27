"""Sincroniza o playlist.json com os arquivos da pasta midia/.

Arquivo novo entra no fim; arquivo apagado sai. Ordem, tempos e avisos são mantidos.
"""
import json
import os
from urllib.parse import quote, unquote

BASE = 'https://alcansolucoes.github.io/Agente-barbearia/midia/'
TIPOS = {'.jpg': 'imagem', '.jpeg': 'imagem', '.png': 'imagem', '.webp': 'imagem',
         '.mp4': 'video', '.webm': 'video'}

with open('playlist.json', encoding='utf-8') as f:
    dados = json.load(f)

arquivos = sorted(n for n in os.listdir('midia') if os.path.splitext(n)[1].lower() in TIPOS)


def nome(slide):
    url = slide.get('url', '')
    return unquote(url[len(BASE):]) if url.startswith(BASE) else None


slides = [s for s in dados['slides'] if nome(s) is None or nome(s) in arquivos]
listados = {nome(s) for s in slides}
ids = {s['id'] for s in slides}

for arquivo in arquivos:
    if arquivo in listados:
        continue
    tipo = TIPOS[os.path.splitext(arquivo)[1].lower()]
    prefixo, rotulo, tempo = ('img', 'Imagem', 10) if tipo == 'imagem' else ('vid', 'Vídeo', 30)
    n = 1
    while f'{prefixo}-{n:02d}' in ids:
        n += 1
    ids.add(f'{prefixo}-{n:02d}')
    slides.append({'id': f'{prefixo}-{n:02d}', 'type': tipo, 'title': f'{rotulo} {n}',
                   'url': BASE + quote(arquivo), 'duration': tempo})

if slides != dados['slides']:
    dados['slides'] = slides
    with open('playlist.json', 'w', encoding='utf-8') as f:
        json.dump(dados, f, ensure_ascii=False, indent=2)
        f.write('\n')
print(len(slides), 'slides na playlist')
