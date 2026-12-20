import { PictureGrid } from "@/components/picture"
import { Button } from "@/components/ui/button"
import { DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { loadEarlier, usePart } from "@/data/earlier"
import { useAction } from "@/data/operations"
import { useThreadPictures } from "@/data/pictures"

export function Pictures() {
  const pictures = useThreadPictures()
  const { part, more } = usePart()
  const earlier = useAction(loadEarlier)
  return (
    <>
      <DialogHeader>
        <DialogTitle>{part ? "Pictures in this part of the thread" : "Pictures"}</DialogTitle>
      </DialogHeader>
      {pictures.length === 0 ? (
        <p className="text-muted-foreground">There are none{more ? " in the messages shown so far" : ""}.</p>
      ) : (
        <div className="max-h-dialog scrollbar-thin overflow-y-auto">
          <PictureGrid pictures={pictures} />
        </div>
      )}
      {more ? (
        <Button
          variant="outline"
          className="justify-self-start"
          disabled={earlier.isPending}
          onClick={() => earlier.mutate()}
        >
          Look in earlier messages
        </Button>
      ) : null}
    </>
  )
}
