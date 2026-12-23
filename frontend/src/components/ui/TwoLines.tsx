import { splitInTwo } from "../../lib/splitInTwo.ts";

/** Et navn på én linje, når der er plads, og ellers på højst to. Aldrig skåret af (#9329). */
export default function TwoLines({ text }: { text: string }) {
  const [first, second] = splitInTwo(text);
  return (
    <span className="whitespace-normal">
      <span className="whitespace-nowrap">{first}</span>
      {second && <>{/\s/.test(text.trim()) ? " " : <wbr />}<span className="whitespace-nowrap">{second}</span></>}
    </span>
  );
}
