import React, { useState, useRef, useEffect } from 'react';

const UploadForm = ({ citizenType, onResult }) => {
  const [imageURL, setImageURL] = useState(null);
  const [fileToSend, setFileToSend] = useState(null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [weight, setWeight] = useState('');

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null); // store stream safely

  const openCamera = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' } // back camera on mobile
      });
      streamRef.current = stream;
      setIsCameraOpen(true);
    } catch {
      setError('Could not access the camera. Please check permissions.');
    }
  };

  useEffect(() => {
    if (!isCameraOpen) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;

    video.srcObject = stream;
    const onLoaded = async () => {
      try {
        await video.play();
      } catch {}
      setIsCameraReady(true);
    };
    video.addEventListener('loadedmetadata', onLoaded);

    return () => {
      video.removeEventListener('loadedmetadata', onLoaded);
    };
  }, [isCameraOpen]);

  const closeCamera = () => {
    setIsCameraReady(false);
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraOpen(false);
  };

  const takePhoto = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    if (!isCameraReady || !video.videoWidth) {
      setError('Camera not ready yet. Please wait a second.');
      return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      blob => {
        const file = new File([blob], 'capture.jpg', { type: 'image/jpeg' });
        setFileToSend(file);
        setImageURL(URL.createObjectURL(file));
      },
      'image/jpeg',
      0.92
    );
    closeCamera();
  };

  const handleFileChange = e => {
    if (e.target.files && e.target.files[0]) {
      setFileToSend(e.target.files[0]);
      setImageURL(URL.createObjectURL(e.target.files[0]));
    }
  };

  const handleClassify = () => {
    if (!fileToSend) {
      setError('Please upload or capture an image first.');
      return;
    }

    setIsLoading(true);
    setError('');

    navigator.geolocation.getCurrentPosition(
      async pos => {
        const formData = new FormData();
        formData.append('file', fileToSend);
        formData.append('citizen_type', citizenType);
        formData.append('lat', pos.coords.latitude);
        formData.append('lng', pos.coords.longitude);
        formData.append('weight', weight);

        try {
          const response = await fetch('http://127.0.0.1:8000/predict/', {
            method: 'POST',
            body: formData
          });
          if (!response.ok) throw new Error('Prediction request failed');
          const data = await response.json();
          onResult(data, weight, imageURL);
        } catch {
          setError('There was a problem with the prediction server.');
        } finally {
          setIsLoading(false);
        }
      },
      () => {
        setError('Could not get location. Please enable it.');
        setIsLoading(false);
      }
    );
  };

  return (
    <div className="logo-screen">
      {isCameraOpen && (
        <div className="camera-modal">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className="camera-view"
          />
          <button className="launch-button" onClick={takePhoto} disabled={!isCameraReady}>
            {isCameraReady ? 'Take Photo' : 'Loading...'}
          </button>
          <button className="launch-button" onClick={closeCamera} style={{ marginLeft: 10 }}>
            Close Camera
          </button>
        </div>
      )}

      <div className="upload-form">
        <h2 className="logo-title">Upload Waste Image</h2>
        <p>
          Selected Type:{' '}
          <strong>{citizenType.charAt(0).toUpperCase() + citizenType.slice(1)}</strong>
        </p>

        <div className="input-options">
          <input type="file" accept="image/*" onChange={handleFileChange} disabled={isLoading} />
          <span>OR</span>
          <button className="launch-button" onClick={openCamera} disabled={isLoading}>
            Use Camera
          </button>
        </div>

        {imageURL && (
          <div className="image-preview">
            <img src={imageURL} alt="Preview" />
          </div>
        )}

        <div className="weight-input">
          <label htmlFor="weight">Estimated Weight (kg): </label>
          <input
            type="number"
            id="weight"
            min="0"
            step="0.01"
            value={weight}
            onChange={e => setWeight(e.target.value)}
            disabled={isLoading}
          />
        </div>

        <button className="launch-button" onClick={handleClassify} disabled={isLoading || !fileToSend}>
          {isLoading ? 'Processing...' : 'Predict Reward'}
        </button>

        {error && <p className="error-message">{error}</p>}
        <canvas ref={canvasRef} style={{ display: 'none' }} />
      </div>
    </div>
  );
};

export default UploadForm;
