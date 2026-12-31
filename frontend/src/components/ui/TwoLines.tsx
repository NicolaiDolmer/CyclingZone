import { splitInTwo } from "../../lib/splitInTwo.ts";

/** Et navn på én linje, når der er plads, og ellers på højst to. Aldrig skåret af (#9329).
 * `short`: del også en kort tekst, fordi cellen skal være smal (Mit hold ved 1440 px). */
export default function TwoLines({ text, short = false }: { text: string; short?: boolean }) {
  const [first, second] = splitInTwo(text, short ? 0 : undefined);
  return (
    <span className="whitespace-normal">
      <span className="whitespace-nowrap">{first}</span>
      {second && <>{/\s/.test(text.trim()) ? " " : <wbr />}<span className="whitespace-nowrap">{second}</span></>}
    </span>
  );
}
