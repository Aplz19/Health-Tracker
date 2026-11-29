"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Quagga from "@ericblade/quagga2";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Camera, X, Loader2, AlertCircle, Check, Settings } from "lucide-react";
import type { TransformedOFFFood } from "@/lib/openfoodfacts/types";

interface BarcodeScannerProps {
  open: boolean;
  onClose: () => void;
  onCreateFood?: () => void;
  /**
   * Persist the scanned food. May be async — the scanner awaits it and blocks
   * dismissal until it settles, so the save can't be lost by closing early.
   */
  onFoodFound: (food: TransformedOFFFood) => void | Promise<void>;
}

type ScanState =
  | { type: "initializing" }
  | { type: "scanning" }
  | { type: "loading"; barcode: string }
  | { type: "found"; food: TransformedOFFFood }
  | { type: "saving"; food: TransformedOFFFood }
  | { type: "save_error"; food: TransformedOFFFood; message: string }
  | { type: "not_found"; barcode: string }
  | { type: "insufficient_nutrition"; message: string }
  | { type: "permission_denied" }
  | { type: "error"; message: string };

// Require the same barcode to be decoded this many times before trusting it.
// Quagga misreads on single frames; requiring agreement filters out garbage.
const CONFIRMATION_THRESHOLD = 2;

type DetectHandler = Parameters<typeof Quagga.onDetected>[0];

export function BarcodeScanner({ open, onClose, onCreateFood, onFoodFound }: BarcodeScannerProps) {
  const [scanState, setScanState] = useState<ScanState>({ type: "initializing" });
  const scannerRef = useRef<HTMLDivElement>(null);
  const hasStartedRef = useRef(false);
  const handledRef = useRef(false);
  const detectionCountsRef = useRef<Map<string, number>>(new Map());
  const detectHandlerRef = useRef<DetectHandler | null>(null);

  const lookupBarcode = useCallback(async (barcode: string) => {
    setScanState({ type: "loading", barcode });

    try {
      const response = await fetch(`/api/food/barcode?barcode=${encodeURIComponent(barcode)}`);
      const data = await response.json();

      if (!response.ok) throw new Error(data.error || "Failed to look up the barcode");
      if (data.code === "insufficient_nutrition") {
        setScanState({ type: "insufficient_nutrition", message: data.error });
      } else if (data.found && data.food) {
        setScanState({ type: "found", food: data.food });
      } else {
        setScanState({ type: "not_found", barcode });
      }
    } catch (error) {
      setScanState({
        type: "error",
        message: error instanceof Error ? error.message : "Failed to lookup barcode",
      });
    }
  }, []);

  const stopScanner = useCallback(() => {
    if (detectHandlerRef.current) {
      Quagga.offDetected(detectHandlerRef.current);
      detectHandlerRef.current = null;
    }
    if (hasStartedRef.current) {
      try {
        Quagga.stop();
      } catch {
        // Quagga wasn't running; safe to ignore
      }
      hasStartedRef.current = false;
    }
    detectionCountsRef.current.clear();
  }, []);

  const startScanner = useCallback(async () => {
    if (!scannerRef.current || hasStartedRef.current) return;

    setScanState({ type: "initializing" });
    handledRef.current = false;
    detectionCountsRef.current.clear();

    try {
      await new Promise<void>((resolve, reject) => {
        Quagga.init(
          {
            inputStream: {
              type: "LiveStream",
              target: scannerRef.current!,
              constraints: {
                facingMode: "environment",
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
            },
            decoder: {
              readers: [
                "ean_reader",
                "ean_8_reader",
                "upc_reader",
                "upc_e_reader",
              ],
            },
            locate: true,
            locator: {
              patchSize: "medium",
              halfSample: true,
            },
          },
          (err) => {
            if (err) {
              reject(err);
              return;
            }
            resolve();
          }
        );
      });

      hasStartedRef.current = true;
      setScanState({ type: "scanning" });

      Quagga.start();

      // Only accept a code once it has been decoded CONFIRMATION_THRESHOLD
      // times — filters out single-frame misreads.
      const handler: DetectHandler = (result) => {
        const code = result?.codeResult?.code;
        if (!code || handledRef.current) return;

        const counts = detectionCountsRef.current;
        const seen = (counts.get(code) ?? 0) + 1;
        counts.set(code, seen);

        if (seen >= CONFIRMATION_THRESHOLD) {
          handledRef.current = true;

          // Vibrate on success
          if (navigator.vibrate) {
            navigator.vibrate(100);
          }

          stopScanner();
          lookupBarcode(code);
        }
      };
      detectHandlerRef.current = handler;
      Quagga.onDetected(handler);

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      if (errorMessage.includes("NotAllowed") ||
          errorMessage.includes("Permission") ||
          errorMessage.includes("not allowed")) {
        setScanState({ type: "permission_denied" });
      } else {
        setScanState({ type: "error", message: errorMessage });
      }
    }
  }, [lookupBarcode, stopScanner]);

  // Start scanner when dialog opens
  useEffect(() => {
    if (open) {
      // Small delay to ensure DOM is ready
      const timer = setTimeout(() => {
        startScanner();
      }, 200);
      return () => clearTimeout(timer);
    } else {
      stopScanner();
    }
  }, [open, startScanner, stopScanner]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopScanner();
    };
  }, [stopScanner]);

  const handleRetry = () => {
    stopScanner();
    setTimeout(() => startScanner(), 100);
  };

  // Await the parent's save before closing. Previously this fired the save and
  // closed in the same tick, so backing out during the (multi-second) round
  // trip lost the food — and on the library screen the panel unmounts on close.
  const handleAddFood = async () => {
    const food =
      scanState.type === "found" || scanState.type === "save_error"
        ? scanState.food
        : null;
    if (!food) return;

    setScanState({ type: "saving", food });
    try {
      await onFoodFound(food);
      onClose();
    } catch (error) {
      setScanState({
        type: "save_error",
        food,
        message: error instanceof Error ? error.message : "Could not save this food",
      });
    }
  };

  const handleClose = () => {
    // Never drop a save that's still in flight.
    if (scanState.type === "saving") return;
    stopScanner();
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && handleClose()}>
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={scanState.type !== "saving"}
        onEscapeKeyDown={(e) => {
          if (scanState.type === "saving") e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (scanState.type === "saving") e.preventDefault();
        }}
        onInteractOutside={(e) => {
          if (scanState.type === "saving") e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Camera className="h-5 w-5" />
            Scan Barcode
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Initializing */}
          {scanState.type === "initializing" && (
            <div className="py-12 text-center space-y-4">
              <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
              <p className="text-sm text-muted-foreground">Starting camera...</p>
            </div>
          )}

          {/* Permission denied */}
          {scanState.type === "permission_denied" && (
            <div className="py-8 space-y-4">
              <div className="flex items-start gap-3 p-4 bg-yellow-50 dark:bg-yellow-950 rounded-lg">
                <Settings className="h-5 w-5 text-yellow-600 mt-0.5" />
                <div>
                  <p className="font-medium text-yellow-900 dark:text-yellow-100">
                    Camera Access Blocked
                  </p>
                  <p className="text-sm text-yellow-700 dark:text-yellow-300 mt-1">
                    Camera permission was denied.
                  </p>
                </div>
              </div>

              <div className="text-sm space-y-2 px-1">
                <p className="font-medium">On iPhone/iPad:</p>
                <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
                  <li>Open Settings → Safari → Camera</li>
                  <li>Set to &quot;Ask&quot; or &quot;Allow&quot;</li>
                  <li>Return here and try again</li>
                </ol>
              </div>

              <Button onClick={handleRetry} className="w-full">
                <Camera className="h-4 w-4 mr-2" />
                Try Again
              </Button>
            </div>
          )}

          {/* Scanner viewport */}
          <div
            ref={scannerRef}
            className="relative w-full rounded-lg overflow-hidden bg-black [&>video]:w-full [&>video]:h-full [&>video]:object-cover [&>canvas]:absolute [&>canvas]:inset-0 [&>canvas]:w-full [&>canvas]:h-full"
            style={{
              height: "300px",
              display: scanState.type === "scanning" || scanState.type === "initializing" ? "block" : "none"
            }}
          >
            {/* Scanning overlay */}
            {scanState.type === "scanning" && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                <div className="w-64 h-20 border-2 border-white/80 rounded-lg relative">
                  <div className="absolute inset-x-0 h-0.5 bg-red-500 animate-pulse" style={{ top: "50%" }} />
                </div>
              </div>
            )}
          </div>

          {scanState.type === "scanning" && (
            <p className="text-sm text-muted-foreground text-center">
              Point at a barcode - it will scan automatically
            </p>
          )}

          {/* Loading state */}
          {scanState.type === "loading" && (
            <div className="py-8 text-center space-y-4">
              <Loader2 className="h-12 w-12 animate-spin mx-auto text-primary" />
              <div>
                <p className="font-medium">Looking up product...</p>
                <p className="text-sm text-muted-foreground">
                  Barcode: {scanState.barcode}
                </p>
              </div>
            </div>
          )}

          {/* Found product */}
          {scanState.type === "found" && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 p-4 bg-green-50 dark:bg-green-950 rounded-lg">
                <Check className="h-5 w-5 text-green-600 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-green-900 dark:text-green-100">
                    Product Found
                  </p>
                  <p className="text-sm text-green-700 dark:text-green-300 truncate">
                    {scanState.food.name}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="p-3 bg-muted rounded-lg">
                  <p className="text-muted-foreground">Serving</p>
                  <p className="font-medium">{scanState.food.serving_size}</p>
                </div>
                <div className="p-3 bg-muted rounded-lg">
                  <p className="text-muted-foreground">Calories</p>
                  <p className="font-medium">{scanState.food.calories} kcal</p>
                </div>
                <div className="p-3 bg-muted rounded-lg">
                  <p className="text-muted-foreground">Protein</p>
                  <p className="font-medium">{scanState.food.protein}g</p>
                </div>
                <div className="p-3 bg-muted rounded-lg">
                  <p className="text-muted-foreground">Carbs</p>
                  <p className="font-medium">{scanState.food.total_carbohydrates}g</p>
                </div>
              </div>

              <div className="flex gap-2">
                <Button variant="outline" onClick={handleRetry} className="flex-1">
                  Scan Another
                </Button>
                <Button onClick={handleAddFood} className="flex-1">
                  Add to Library
                </Button>
              </div>
            </div>
          )}

          {/* Saving — dialog cannot be dismissed while this is on screen */}
          {scanState.type === "saving" && (
            <div className="py-8 text-center space-y-4">
              <Loader2 className="h-12 w-12 animate-spin mx-auto text-primary" />
              <div>
                <p className="font-medium">Saving to your library...</p>
                <p className="text-sm text-muted-foreground truncate px-4">
                  {scanState.food.name}
                </p>
                <p className="text-xs text-muted-foreground mt-2">
                  Hang tight — don&apos;t close this yet.
                </p>
              </div>
            </div>
          )}

          {/* Save failed — keep the food so it can be retried */}
          {scanState.type === "save_error" && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 p-4 bg-red-50 dark:bg-red-950 rounded-lg">
                <AlertCircle className="h-5 w-5 text-red-600 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-medium text-red-900 dark:text-red-100">
                    Couldn&apos;t save
                  </p>
                  <p className="text-sm text-red-700 dark:text-red-300">
                    {scanState.message}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={handleClose} className="flex-1">
                  Close
                </Button>
                <Button onClick={handleAddFood} className="flex-1">
                  Try Again
                </Button>
              </div>
            </div>
          )}

          {/* Not found */}
          {scanState.type === "not_found" && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 p-4 bg-yellow-50 dark:bg-yellow-950 rounded-lg">
                <AlertCircle className="h-5 w-5 text-yellow-600 mt-0.5" />
                <div>
                  <p className="font-medium text-yellow-900 dark:text-yellow-100">
                    Product Not Found
                  </p>
                  <p className="text-sm text-yellow-700 dark:text-yellow-300">
                    Barcode {scanState.barcode} is not in the database
                  </p>
                </div>
              </div>
              <Button onClick={handleRetry} className="w-full">
                Scan Another
              </Button>
            </div>
          )}

          {scanState.type === "insufficient_nutrition" && (
            <div className="space-y-4">
              <div role="alert" className="rounded-lg border p-4">
                <p className="font-medium">Nutrition information is incomplete</p>
                <p className="text-sm text-muted-foreground">{scanState.message}</p>
                {!onCreateFood && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    Open Food Library and choose Create Food to enter it manually.
                  </p>
                )}
              </div>
              {onCreateFood && <Button onClick={onCreateFood} className="w-full">Create Food</Button>}
              <Button onClick={handleRetry} variant="outline" className="w-full">Scan Another</Button>
            </div>
          )}

          {/* Error */}
          {scanState.type === "error" && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 p-4 bg-red-50 dark:bg-red-950 rounded-lg">
                <X className="h-5 w-5 text-red-600 mt-0.5" />
                <div>
                  <p className="font-medium text-red-900 dark:text-red-100">Error</p>
                  <p className="text-sm text-red-700 dark:text-red-300">
                    {scanState.message}
                  </p>
                </div>
              </div>
              <Button onClick={handleRetry} className="w-full">
                Try Again
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
