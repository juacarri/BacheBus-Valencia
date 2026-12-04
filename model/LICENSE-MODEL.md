# Licencia del modelo

El modelo provisional `model/*.onnx` se ha entrenado con Ultralytics YOLO26, que se distribuye con licencia **AGPL-3.0**. Ultralytics considera que esa licencia se extiende a los modelos entrenados con su software. La AGPL-3.0 no permite añadir restricciones como «no comercial», así que **este fichero no queda cubierto por la licencia CC BY-NC-SA 4.0** del resto de BacheBus: se rige por la AGPL-3.0 (o por la licencia empresarial de Ultralytics, si se contrata).

Datos de entrenamiento del modelo provisional: *Pothole Detection Dataset* de Chitale, Kekre, Shenai, Karani y Gala (IVCNZ 2020), repositorio `jaygala24/pothole-detection` con licencia MIT; las fotos proceden de la web.

Si quieres que todo el proyecto, modelo incluido, quede bajo CC BY-NC-SA 4.0, hay dos caminos:

1. Contratar la licencia empresarial de Ultralytics.
2. Entrenar con un detector de licencia permisiva (por ejemplo RF-DETR, Apache-2.0) y exportarlo a ONNX. La app acepta cualquier detector con salida `[1,300,6]` (x1, y1, x2, y2, puntuación, clase) o `[1,4+clases,N]`.

Ten en cuenta también la licencia de los datos: RDD2022 es CC BY-SA 4.0.
