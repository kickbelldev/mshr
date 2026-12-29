import type { Token, Tokens } from "marked";
import { type ComponentChildren, createContext } from "preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { childrenOf, imagesOf, isRemote, parseMarkdown } from "../src/markdown.js";
import type { Controls } from "./format.js";
import { say } from "./words.js";

/**
 * 에이전트와 사용자가 쓴 글을 서식대로 그린다. 토큰을 화면 요소로 옮기기만 하고 HTML을 넣지 않으므로
 * 글에 든 태그나 스크립트는 글자로 보인다. 그림은 화면을 띄운 쪽이 읽어 준 것만 보이고 네트워크에서 받지 않는다.
 */
interface Media extends Pick<Controls, "onImage" | "onLink"> {
  /** 한 번 읽은 그림. 다시 그릴 때 바로 보이고, 그사이 바뀌었으면 새로 읽은 것으로 바뀐다. */
  seen: Map<string, string>;
  zoom: (image: Shown) => void;
}
interface Shown { url: string; alt: string }
const Context = createContext<Media>({ seen: new Map(), zoom: () => {} });

export function MarkdownProvider({ onImage, onLink, children }: Pick<Controls, "onImage" | "onLink"> & { children: ComponentChildren }) {
  const [seen] = useState(() => new Map<string, string>());
  const [shown, zoom] = useState<Shown>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (shown) dialog.current?.showModal(); }, [shown]);
  return (
    <Context.Provider value={{ onImage, onLink, seen, zoom }}>
      {children}
      {shown && <dialog class="mm-zoom" ref={dialog} aria-label={shown.alt || say("Image")} onClose={() => zoom(undefined)} onClick={() => dialog.current?.close()}>
        <img src={shown.url} alt={shown.alt} />
      </dialog>}
    </Context.Provider>
  );
}

/** HTML 한 장에 실어 둔 그림을 쓰는 조작. */
export const embedded = (images: Record<string, string>): Controls => ({ onImage: async (src) => (Object.hasOwn(images, src) ? images[src] : undefined) });

/** label: 버튼 안의 글. 누를 수 있는 것(링크, 그림)을 넣지 않는다. */
export function Markdown({ text, class: name = "", label }: { text: string; class?: string; label?: boolean }) {
  const tokens = useMemo(() => parseMarkdown(text), [text]);
  return <div class={`mm-md ${name}`}>{tokens.map((t) => draw(t, label))}</div>;
}

/** 글에 든 그림만. */
export function Figures({ text }: { text: string }) {
  const images = useMemo(() => imagesOf(parseMarkdown(text)), [text]);
  return <>{images.map((image) => <Picture key={image.href} src={image.href} alt={image.text} />)}</>;
}

function draw(token: Token, label?: boolean): ComponentChildren {
  const inside = () => childrenOf(token).map((t) => draw(t, label));
  switch (token.type) {
    case "space": return null;
    case "paragraph": return <p>{inside()}</p>;
    // 패널 제목(h2, h3)보다 아래 단계 하나로 충분하다.
    case "heading": return <h4>{inside()}</h4>;
    case "blockquote": return <blockquote>{inside()}</blockquote>;
    case "hr": return <hr />;
    case "br": return <br />;
    case "strong": return <strong>{inside()}</strong>;
    case "em": return <em>{inside()}</em>;
    case "del": return <del>{inside()}</del>;
    case "codespan": return <code>{token.text}</code>;
    case "code": return <pre><code>{token.text}</code></pre>;
    case "checkbox": return <input type="checkbox" checked={token.checked} disabled />;
    case "list": return token.ordered ? <ol start={token.start || 1}>{inside()}</ol> : <ul>{inside()}</ul>;
    case "list_item": return <li>{inside()}</li>;
    case "table": return <Table table={token as Tokens.Table} label={label} />;
    case "link": return <Link link={token as Tokens.Link} label={label}>{inside()}</Link>;
    case "image": return label ? token.text : <Picture src={token.href} alt={token.text} />;
    default: return token.type === "text" && token.tokens ? inside() : (token as Tokens.Text).text ?? token.raw;
  }
}

function Table({ table, label }: { table: Tokens.Table; label?: boolean }) {
  const cells = (row: Tokens.TableCell[], Cell: "th" | "td") => (
    <tr>{row.map((cell) => <Cell style={cell.align ? { textAlign: cell.align } : undefined}>{cell.tokens.map((t) => draw(t, label))}</Cell>)}</tr>
  );
  return (
    <div class="mm-table">
      <table>
        <thead>{cells(table.header, "th")}</thead>
        <tbody>{table.rows.map((row) => cells(row, "td"))}</tbody>
      </table>
    </div>
  );
}

function Link({ link, label, children }: { link: Tokens.Link; label?: boolean; children: ComponentChildren }) {
  const { onLink } = useContext(Context);
  const { href, text } = link;
  // 웹 주소만 연다. 파일 경로는 화면에서 열 수 없으므로 경로를 읽을 수 있게 적는다.
  if (label || !isRemote(href)) return <>{children}{!label && href !== text && <> (<code>{href}</code>)</>}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href}
      onClick={(e) => {
        if (!onLink) return;
        e.preventDefault();
        onLink(href);
      }}>{children}</a>
  );
}

function Picture({ src, alt }: { src: string; alt: string }) {
  const { onImage, seen, zoom } = useContext(Context);
  const [url, setUrl] = useState(seen.get(src));
  const [failed, setFailed] = useState(false);
  const readable = !!onImage && !isRemote(src);
  useEffect(() => {
    if (!readable) return;
    let gone = false;
    const show = (next?: string) => {
      if (next) seen.set(src, next);
      if (gone) return;
      setUrl((cur) => next ?? cur);
      setFailed(!next);
    };
    onImage(src).then(show, () => show());
    return () => { gone = true; };
  }, [src, readable]);
  if (isRemote(src)) return <Link link={{ type: "link", raw: src, href: src, text: alt, tokens: [] }}>{alt || src}</Link>;
  if (url) return <button type="button" class="mm-image" title={say("Show larger")} onClick={() => zoom({ url, alt })}><img src={url} alt={alt || say("Image")} /></button>;
  return <span class="mm-image-none">{readable && !failed ? say("Loading image…") : say("Image not available")}{alt && ` · ${alt}`} (<code>{src}</code>)</span>;
}
