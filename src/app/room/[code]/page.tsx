import { Suspense } from "react";
import { KinoRoom } from "@/components/KinoRoom";

async function RoomResolver({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  return <KinoRoom roomCode={code} />;
}

export default function RoomPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="h-screen w-screen bg-[#08090B] flex items-center justify-center text-xs font-mono text-zinc-400">
          Opening Kino room...
        </div>
      }
    >
      <RoomResolver params={params} />
    </Suspense>
  );
}
