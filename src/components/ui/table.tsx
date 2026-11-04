"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * Tableau de la charte (classe `data-table`, voir globals.css) : en-tête en verre dépoli, cellules qui
 * passent à la ligne plutôt que de déborder, champs de saisie transparents jusqu'au survol.
 * `maxHeight` : défilement vertical seulement, en-tête collant. Pas de défilement horizontal : un tableau
 * trop large se corrige en regroupant ou en repliant des colonnes, pas en élargissant le conteneur.
 */
function Table({
  className,
  maxHeight,
  containerClassName,
  ...props
}: React.ComponentProps<"table"> & { maxHeight?: string; containerClassName?: string }) {
  return (
    <div
      data-slot="table-container"
      data-scroll={maxHeight ? "" : undefined}
      style={maxHeight ? { maxHeight } : undefined}
      className={cn(
        "relative w-full overflow-x-clip",
        maxHeight && "overflow-y-auto",
        containerClassName
      )}
    >
      <table
        data-slot="table"
        className={cn("data-table caption-bottom", className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={className}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={className}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "font-medium",
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "transition-colors data-[state=selected]:bg-muted",
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "[&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "[&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
